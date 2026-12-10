//! Freesound APIv2 text search, restricted to Creative Commons 0.
//! Previews (HQ MP3, ~128 kb/s) need only an API key; original files need
//! per-user OAuth2, so the library imports the HQ preview.

use super::{check_status, LengthFilter, LibraryError, LibraryItem, SearchOptions, SearchPage};
use crate::model::LicenseProvider;
use serde::Deserialize;

pub const PAGE_SIZE: u32 = 30;
const FIELDS: &str = "id,name,username,duration,license,previews,images,url,tags";
pub const CC0_URL: &str = "https://creativecommons.org/publicdomain/zero/1.0/";

#[derive(Deserialize)]
struct Response {
    count: u64,
    next: Option<String>,
    results: Vec<Sound>,
}

#[derive(Deserialize)]
struct Sound {
    id: u64,
    name: String,
    username: String,
    #[serde(default)]
    duration: f64,
    license: String,
    #[serde(default)]
    previews: std::collections::HashMap<String, String>,
    #[serde(default)]
    images: std::collections::HashMap<String, String>,
    url: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
}

/// Freesound reports licences either by name or by deed URL depending on API version.
pub fn is_cc0(license: &str) -> bool {
    let l = license.to_ascii_lowercase();
    l == "creative commons 0" || l.contains("publicdomain/zero")
}

pub fn filter(length: LengthFilter) -> String {
    let base = r#"license:"Creative Commons 0""#;
    match length {
        LengthFilter::Any => base.into(),
        LengthFilter::Short => format!("{base} duration:[0 TO 2]"),
        LengthFilter::Medium => format!("{base} duration:[2 TO 10]"),
        LengthFilter::Long => format!("{base} duration:[10 TO *]"),
    }
}

fn normalize(s: Sound) -> Option<LibraryItem> {
    if !is_cc0(&s.license) {
        return None;
    }
    let preview = s.previews.get("preview-hq-mp3").or_else(|| s.previews.get("preview-lq-mp3"))?.clone();
    Some(LibraryItem {
        provider: LicenseProvider::Freesound,
        id: s.id.to_string(),
        title: s.name,
        creator_url: Some(format!("https://freesound.org/people/{}/", s.username)),
        creator: s.username,
        duration_sec: s.duration,
        license: "CC0 1.0".into(),
        license_url: CC0_URL.into(),
        attribution_required: false,
        attribution: None,
        source_url: s.url.unwrap_or_else(|| format!("https://freesound.org/s/{}/", s.id)),
        download_url: preview.clone(),
        preview_url: preview,
        file_ext: "mp3".into(),
        waveform_image: s.images.get("waveform_m").cloned(),
        platform: None,
        tags: s.tags.into_iter().take(8).collect(),
    })
}

pub fn parse(json: &str, page: u32) -> Result<SearchPage, LibraryError> {
    let r: Response = serde_json::from_str(json).map_err(|e| LibraryError::Invalid(format!("unexpected Freesound response: {e}")))?;
    Ok(SearchPage { has_more: r.next.is_some(), total: r.count, page, items: r.results.into_iter().filter_map(normalize).collect() })
}

pub async fn search(http: &reqwest::Client, base: &str, key: Option<&str>, query: &str, page: u32, opts: &SearchOptions) -> Result<SearchPage, LibraryError> {
    let key = key.filter(|k| !k.is_empty()).ok_or(LibraryError::NoKey)?;
    let page_s = page.to_string();
    let size = PAGE_SIZE.to_string();
    let filter = filter(opts.length);
    let res = http
        .get(format!("{base}/search/"))
        .query(&[("query", query), ("filter", &filter), ("fields", FIELDS), ("page", &page_s), ("page_size", &size), ("token", key)])
        .send()
        .await?;
    if res.status().as_u16() == 404 && page > 1 {
        return Ok(SearchPage { items: vec![], total: 0, page, has_more: false });
    }
    check_status("Freesound", res.status())?;
    parse(&res.text().await?, page)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
      "count": 2, "next": "https://freesound.org/apiv2/search/?page=2", "previous": null,
      "results": [
        {"id": 1, "name": "Whoosh fast", "username": "foley_guy", "duration": 0.84,
         "license": "http://creativecommons.org/publicdomain/zero/1.0/",
         "previews": {"preview-hq-mp3": "https://cdn.freesound.org/previews/0/1_2-hq.mp3", "preview-lq-mp3": "x"},
         "images": {"waveform_m": "https://cdn.freesound.org/displays/0/1_2_wave_M.png"},
         "url": "https://freesound.org/people/foley_guy/sounds/1/", "tags": ["whoosh", "swish"]},
        {"id": 2, "name": "Leaked BY", "username": "u", "duration": 1, "license": "Attribution",
         "previews": {"preview-hq-mp3": "y"}}
      ]
    }"#;

    #[test]
    fn keeps_only_cc0() {
        let p = parse(SAMPLE, 1).unwrap();
        assert_eq!(p.items.len(), 1);
        assert!(p.has_more);
        let it = &p.items[0];
        assert_eq!(it.license, "CC0 1.0");
        assert!(!it.attribution_required);
        assert_eq!(it.creator_url.as_deref(), Some("https://freesound.org/people/foley_guy/"));
        assert!(it.download_url.ends_with("-hq.mp3"));
    }

    #[test]
    fn builds_duration_filters() {
        assert_eq!(filter(LengthFilter::Short), r#"license:"Creative Commons 0" duration:[0 TO 2]"#);
        assert!(is_cc0("Creative Commons 0"));
        assert!(!is_cc0("Attribution NonCommercial"));
    }
}
