//! Openverse audio search (category=music). Openverse aggregates Jamendo,
//! Freesound, Wikimedia Commons and others. Only licences that allow
//! commercial use and synchronisation are accepted: CC0 and the Public Domain
//! Mark by default, plus CC BY when the user opts into crediting.

use super::{check_status, ext_from_url, LengthFilter, LibraryError, LibraryItem, SearchOptions, SearchPage};
use crate::model::LicenseProvider;
use serde::Deserialize;

pub const PAGE_SIZE: u32 = 20;

#[derive(Deserialize)]
struct Response {
    result_count: u64,
    page_count: u32,
    results: Vec<Audio>,
}

#[derive(Deserialize)]
struct Audio {
    id: String,
    title: Option<String>,
    foreign_landing_url: Option<String>,
    url: Option<String>,
    creator: Option<String>,
    creator_url: Option<String>,
    license: String,
    license_version: Option<String>,
    license_url: Option<String>,
    provider: Option<String>,
    source: Option<String>,
    filetype: Option<String>,
    attribution: Option<String>,
    duration: Option<u64>,
    #[serde(default)]
    tags: Option<Vec<Tag>>,
}

#[derive(Deserialize)]
struct Tag {
    name: String,
}

pub fn allowed(opts: &SearchOptions) -> &'static [&'static str] {
    if opts.allow_attribution {
        &["cc0", "pdm", "by"]
    } else {
        &["cc0", "pdm"]
    }
}

fn license_name(code: &str, version: Option<&str>) -> String {
    let v = version.unwrap_or("").trim();
    let name = match code {
        "cc0" => "CC0",
        "pdm" => "Public Domain Mark",
        "by" => "CC BY",
        other => return other.to_uppercase(),
    };
    if v.is_empty() { name.into() } else { format!("{name} {v}") }
}

fn length_param(l: LengthFilter) -> Option<&'static str> {
    match l {
        LengthFilter::Any => None,
        LengthFilter::Short => Some("shortest,short"),
        LengthFilter::Medium => Some("medium"),
        LengthFilter::Long => Some("long"),
    }
}

fn normalize(a: Audio, opts: &SearchOptions) -> Option<LibraryItem> {
    let code = a.license.to_ascii_lowercase();
    if !allowed(opts).contains(&code.as_str()) {
        return None;
    }
    let url = a.url.filter(|u| u.starts_with("https://") || u.starts_with("http://"))?;
    let ext = a
        .filetype
        .as_deref()
        .map(str::to_ascii_lowercase)
        .filter(|e| super::AUDIO_EXT.contains(&e.as_str()))
        .or_else(|| ext_from_url(&url))
        .unwrap_or_else(|| "mp3".into());
    let needs_credit = code == "by";
    let platform = a.source.or(a.provider);
    Some(LibraryItem {
        provider: LicenseProvider::Openverse,
        title: a.title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Untitled".into()),
        creator: a.creator.unwrap_or_else(|| "Unknown".into()),
        creator_url: a.creator_url,
        duration_sec: a.duration.unwrap_or(0) as f64 / 1000.0,
        license: license_name(&code, a.license_version.as_deref()),
        license_url: a.license_url.unwrap_or_default(),
        attribution_required: needs_credit,
        attribution: a.attribution,
        source_url: a.foreign_landing_url.unwrap_or_else(|| format!("https://openverse.org/audio/{}", a.id)),
        preview_url: url.clone(),
        download_url: url,
        file_ext: ext,
        waveform_image: None,
        platform,
        tags: a.tags.unwrap_or_default().into_iter().map(|t| t.name).take(8).collect(),
        id: a.id,
    })
}

pub fn parse(json: &str, page: u32, opts: &SearchOptions) -> Result<SearchPage, LibraryError> {
    let r: Response = serde_json::from_str(json).map_err(|e| LibraryError::Invalid(format!("unexpected Openverse response: {e}")))?;
    Ok(SearchPage { has_more: page < r.page_count, total: r.result_count, page, items: r.results.into_iter().filter_map(|a| normalize(a, opts)).collect() })
}

pub async fn search(http: &reqwest::Client, base: &str, query: &str, page: u32, opts: &SearchOptions) -> Result<SearchPage, LibraryError> {
    let mut params: Vec<(&str, String)> = vec![
        ("q", query.chars().take(200).collect()),
        ("category", "music".into()),
        ("license", allowed(opts).join(",")),
        ("page", page.to_string()),
        ("page_size", PAGE_SIZE.to_string()),
        ("filter_dead", "true".into()),
        ("mature", "false".into()),
    ];
    if let Some(l) = length_param(opts.length) {
        params.push(("length", l.into()));
    }
    let res = http.get(format!("{base}/audio/")).query(&params).send().await?;
    if res.status().as_u16() == 400 && page > 1 {
        return Ok(SearchPage { items: vec![], total: 0, page, has_more: false });
    }
    check_status("Openverse", res.status())?;
    parse(&res.text().await?, page, opts)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{"result_count": 3, "page_count": 2, "page_size": 20, "page": 1, "results": [
      {"id": "a1", "title": "Lofi Night", "url": "https://mp3d.jamendo.com/download/track/1/mp32/", "creator": "Beats",
       "creator_url": "https://www.jamendo.com/artist/9", "license": "by", "license_version": "4.0",
       "license_url": "https://creativecommons.org/licenses/by/4.0/", "provider": "jamendo", "source": "jamendo",
       "filetype": "mp32", "attribution": "\"Lofi Night\" by Beats is licensed under CC BY 4.0.", "duration": 184000,
       "foreign_landing_url": "https://www.jamendo.com/track/1", "tags": [{"name": "lofi"}]},
      {"id": "a2", "title": "Ambient Bed", "url": "https://upload.wikimedia.org/a/b/Ambient.ogg", "creator": "X",
       "license": "cc0", "license_version": "1.0", "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
       "source": "wikimedia_audio", "filetype": null, "attribution": null, "duration": 61000},
      {"id": "a3", "title": "NC track", "url": "https://x/y.mp3", "license": "by-nc", "duration": 1000}
    ]}"#;

    #[test]
    fn default_mode_is_public_domain_only() {
        let opts = SearchOptions::default();
        let p = parse(SAMPLE, 1, &opts).unwrap();
        assert_eq!(p.items.len(), 1);
        let it = &p.items[0];
        assert_eq!(it.license, "CC0 1.0");
        assert_eq!(it.file_ext, "ogg");
        assert_eq!(it.duration_sec, 61.0);
        assert_eq!(it.platform.as_deref(), Some("wikimedia_audio"));
        assert!(p.has_more);
    }

    #[test]
    fn attribution_mode_adds_cc_by_but_never_nc() {
        let opts = SearchOptions { allow_attribution: true, ..Default::default() };
        let p = parse(SAMPLE, 1, &opts).unwrap();
        assert_eq!(p.items.len(), 2);
        let by = &p.items[0];
        assert!(by.attribution_required);
        assert_eq!(by.license, "CC BY 4.0");
        assert_eq!(by.file_ext, "mp3", "jamendo's 'mp32' filetype falls back");
        assert!(by.attribution.as_deref().unwrap().contains("Beats"));
        assert!(!p.items.iter().any(|i| i.license.contains("NC")));
    }
}
