//! Streams a library file into the persistent audio cache, hashing it on
//! the way, and writes a licence receipt next to it so proof of licence
//! survives even if the project file is lost.

use super::{LibraryError, LibraryItem};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

pub const MAX_BYTES: u64 = 250 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub item: LibraryItem,
    pub retrieved_at: String,
    pub sha256: String,
    pub bytes: u64,
    pub file: String,
}

fn safe_component(s: &str) -> String {
    let out: String = s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).take(64).collect();
    if out.is_empty() { "item".into() } else { out }
}

pub fn target_path(dir: &Path, item: &LibraryItem) -> PathBuf {
    let provider = serde_json::to_value(item.provider).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default();
    dir.join(format!("{}-{}.{}", provider, safe_component(&item.id), safe_component(&item.file_ext)))
}

pub fn receipt_path(file: &Path) -> PathBuf {
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(".license.json");
    file.with_file_name(name)
}

fn read_receipt(file: &Path) -> Option<Receipt> {
    let bytes = std::fs::read(receipt_path(file)).ok()?;
    let r: Receipt = serde_json::from_slice(&bytes).ok()?;
    (file.metadata().ok()?.len() == r.bytes).then_some(r)
}

/// Downloads `item` into `dir` unless a verified copy is already cached.
/// `progress(received, total)` fires as chunks arrive.
pub async fn fetch(http: &reqwest::Client, dir: &Path, item: &LibraryItem, mut progress: impl FnMut(u64, Option<u64>)) -> Result<Receipt, LibraryError> {
    let url = &item.download_url;
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(LibraryError::Invalid("refusing non-HTTP download URL".into()));
    }
    let file = target_path(dir, item);
    if let Some(r) = read_receipt(&file) {
        return Ok(r);
    }
    tokio::fs::create_dir_all(dir).await.map_err(|e| LibraryError::Invalid(e.to_string()))?;

    let res = http.get(url).send().await?;
    super::check_status("download host", res.status())?;
    if let Some(ct) = res.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
        let ct = ct.to_ascii_lowercase();
        if ct.starts_with("text/") || ct.contains("html") || ct.contains("json") {
            return Err(LibraryError::Invalid(format!("expected audio, got {ct}")));
        }
    }
    let total = res.content_length();
    if total.is_some_and(|t| t > MAX_BYTES) {
        return Err(LibraryError::Invalid("file is larger than 250 MB".into()));
    }

    let part = file.with_extension(format!("{}.part", item.file_ext));
    let mut out = tokio::fs::File::create(&part).await.map_err(|e| LibraryError::Invalid(e.to_string()))?;
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut stream = res.bytes_stream();
    let result: Result<(), LibraryError> = async {
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            received += chunk.len() as u64;
            if received > MAX_BYTES {
                return Err(LibraryError::Invalid("file is larger than 250 MB".into()));
            }
            hasher.update(&chunk);
            out.write_all(&chunk).await.map_err(|e| LibraryError::Invalid(e.to_string()))?;
            progress(received, total);
        }
        out.flush().await.map_err(|e| LibraryError::Invalid(e.to_string()))?;
        if received == 0 {
            return Err(LibraryError::Invalid("empty download".into()));
        }
        Ok(())
    }
    .await;
    drop(out);
    if let Err(e) = result {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(e);
    }
    tokio::fs::rename(&part, &file).await.map_err(|e| LibraryError::Invalid(e.to_string()))?;

    let receipt = Receipt {
        item: item.clone(),
        retrieved_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        sha256: hasher.finalize().iter().map(|b| format!("{b:02x}")).collect(),
        bytes: received,
        file: file.to_string_lossy().into_owned(),
    };
    let json = serde_json::to_vec_pretty(&receipt).map_err(|e| LibraryError::Invalid(e.to_string()))?;
    tokio::fs::write(receipt_path(&file), json).await.map_err(|e| LibraryError::Invalid(e.to_string()))?;
    Ok(receipt)
}
