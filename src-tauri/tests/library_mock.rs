//! Exercises search request formatting, licence enforcement and the
//! download/receipt path against a local mock of both APIs.

use sbe_lib::library::{self, download, LengthFilter, SearchOptions};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

async fn serve(log: Arc<Mutex<Vec<String>>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let host = base.clone();
    tokio::spawn(async move {
        loop {
            let (mut sock, _) = listener.accept().await.unwrap();
            let log = log.clone();
            let host = host.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let target = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                log.lock().unwrap().push(target.clone());
                let (ctype, body): (&str, Vec<u8>) = if target.starts_with("/apiv2/search/") {
                    if !target.contains("token=good") {
                        let _ = sock.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                        return;
                    }
                    ("application/json", format!(r#"{{"count":1,"next":null,"results":[{{"id":7,"name":"Riser","username":"sfx","duration":3.2,
                        "license":"Creative Commons 0","previews":{{"preview-hq-mp3":"{host}/files/riser.mp3"}},"images":{{}},"url":"https://freesound.org/s/7/","tags":[]}}]}}"#).into_bytes())
                } else if target.starts_with("/v1/audio/") {
                    ("application/json", format!(r#"{{"result_count":1,"page_count":1,"results":[{{"id":"m1","title":"Bed","url":"{host}/files/page.html",
                        "creator":"C","license":"cc0","license_version":"1.0","license_url":"https://creativecommons.org/publicdomain/zero/1.0/","duration":5000}}]}}"#).into_bytes())
                } else if target == "/files/riser.mp3" {
                    ("audio/mpeg", vec![0xFFu8; 50_000])
                } else {
                    ("text/html", b"<html>not audio</html>".to_vec())
                };
                let head = format!("HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = sock.write_all(head.as_bytes()).await;
                let _ = sock.write_all(&body).await;
            });
        }
    });
    base
}

#[tokio::test]
async fn search_and_download_against_mock() {
    let log: Arc<Mutex<Vec<String>>> = Arc::default();
    let base = serve(log.clone()).await;
    let http = library::client();
    let opts = SearchOptions { length: LengthFilter::Medium, allow_attribution: false };

    // Missing / rejected keys surface as clear errors.
    assert!(matches!(library::freesound::search(&http, &format!("{base}/apiv2"), None, "riser", 1, &opts).await, Err(library::LibraryError::NoKey)));
    assert!(matches!(library::freesound::search(&http, &format!("{base}/apiv2"), Some("bad"), "riser", 1, &opts).await, Err(library::LibraryError::BadKey)));

    let page = library::freesound::search(&http, &format!("{base}/apiv2"), Some("good"), "riser", 1, &opts).await.unwrap();
    assert_eq!(page.items.len(), 1);
    let req = log.lock().unwrap().iter().rev().find(|r| r.contains("token=good")).cloned().unwrap();
    assert!(req.contains("license%3A%22Creative+Commons+0%22") || req.contains("license%3A%22Creative%20Commons%200%22"), "{req}");
    assert!(req.contains("duration%3A%5B2+TO+10%5D") || req.contains("duration%3A%5B2%20TO%2010%5D"), "{req}");

    let music = library::openverse::search(&http, &format!("{base}/v1"), "chill", 1, &SearchOptions::default()).await.unwrap();
    let oreq = log.lock().unwrap().iter().find(|r| r.starts_with("/v1/audio/")).cloned().unwrap();
    assert!(oreq.contains("category=music") && oreq.contains("license=cc0%2Cpdm"), "{oreq}");

    let dir = std::env::temp_dir().join(format!("sbe-lib-{}", std::process::id()));
    let mut ticks = 0;
    let r = download::fetch(&http, &dir, &page.items[0], |_, _| ticks += 1).await.unwrap();
    assert_eq!(r.bytes, 50_000);
    assert_eq!(r.sha256.len(), 64);
    assert!(ticks > 0);
    assert!(std::path::Path::new(&r.file).ends_with("freesound-7.mp3"));
    assert!(download::receipt_path(std::path::Path::new(&r.file)).exists());

    // Cached: no new request for the file.
    let before = log.lock().unwrap().len();
    let again = download::fetch(&http, &dir, &page.items[0], |_, _| ()).await.unwrap();
    assert_eq!(again.sha256, r.sha256);
    assert_eq!(log.lock().unwrap().len(), before);

    // HTML instead of audio is refused and leaves nothing behind.
    let err = download::fetch(&http, &dir, &music.items[0], |_, _| ()).await.unwrap_err();
    assert!(err.to_string().contains("expected audio"), "{err}");
    assert!(!download::target_path(&dir, &music.items[0]).exists());

    std::fs::remove_dir_all(dir).ok();
}
