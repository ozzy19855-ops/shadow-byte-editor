//! Content-addressed cache naming. Keys combine path, size and mtime, so a
//! replaced file gets fresh proxies while the same file reuses them across
//! projects.

use crate::paths::AppPaths;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// Waveform resolution shared with the frontend (`src/media/waveforms.ts`).
pub const PEAKS_PER_SEC: u32 = 100;

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

pub fn key(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis();
    let id = format!("{}|{}|{}", path.to_string_lossy().to_lowercase(), meta.len(), mtime);
    Some(format!("{:016x}", fnv1a(id.as_bytes())))
}

#[derive(Debug, Clone)]
pub struct CacheFiles {
    pub proxy: PathBuf,
    pub peaks: PathBuf,
    pub thumb: PathBuf,
}

pub fn files(paths: &AppPaths, key: &str) -> CacheFiles {
    CacheFiles {
        proxy: paths.proxies.join(format!("{key}.mp4")),
        peaks: paths.waveforms.join(format!("{key}.peaks")),
        thumb: paths.thumbnails.join(format!("{key}.jpg")),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn stable_hash() {
        assert_eq!(super::fnv1a(b"abc"), 0xe71f_a219_0541_574b);
    }
}
