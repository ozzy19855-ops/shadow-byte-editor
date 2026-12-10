//! The ffmpeg invocations behind each background job. All functions block;
//! the job queue runs them on its own worker threads.

use super::cache::PEAKS_PER_SEC;
use crate::process::{background, hidden};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

pub const PROXY_EDGE: u32 = 640;
const PEAK_SAMPLE_RATE: u32 = 8000;

pub type Progress<'a> = &'a mut dyn FnMut(f64);

fn tmp_path(out: &Path) -> PathBuf {
    let mut name = out.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    out.with_file_name(name)
}

/// Waits for the child, killing it if `cancel` flips. Returns success.
fn wait_cancellable(child: &mut Child, cancel: &AtomicBool) -> Result<bool, String> {
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("cancelled".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status.success()),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(e.to_string()),
        }
    }
}

fn stderr_tail(child: &mut Child) -> String {
    let mut s = String::new();
    if let Some(mut e) = child.stderr.take() {
        let _ = e.read_to_string(&mut s);
    }
    s.lines().rfind(|l| !l.trim().is_empty()).unwrap_or("ffmpeg failed").to_string()
}

/// 640px long-edge, all-intra H.264 proxy so every frame is a keyframe and
/// seeking or J/K/L shuttling never waits on GOP decode.
pub fn proxy(ffmpeg: &Path, input: &Path, out: &Path, duration_sec: f64, cancel: &AtomicBool, progress: Progress) -> Result<(), String> {
    let tmp = tmp_path(out);
    let scale = format!("scale=w={PROXY_EDGE}:h={PROXY_EDGE}:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p");
    let mut child = background(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-i"])
        .arg(input)
        .args(["-map", "0:v:0", "-map", "0:a:0?", "-vf", &scale])
        .args(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-g", "1", "-bf", "0"])
        .args(["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"])
        .args(["-movflags", "+faststart", "-f", "mp4", "-progress", "pipe:1", "-nostats"])
        .arg(&tmp)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("could not start ffmpeg: {e}"))?;

    let stdout = child.stdout.take().expect("piped stdout");
    let total_us = (duration_sec * 1_000_000.0).max(1.0);
    let (tx, rx) = std::sync::mpsc::channel::<f64>();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(v) = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms=")) {
                if let Ok(us) = v.trim().parse::<f64>() {
                    let _ = tx.send((us / total_us).clamp(0.0, 1.0));
                }
            }
        }
    });

    let result = loop {
        while let Ok(p) = rx.try_recv() {
            progress(p);
        }
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            break Err("cancelled".to_string());
        }
        match child.try_wait() {
            Ok(Some(s)) if s.success() => break Ok(()),
            Ok(Some(_)) => break Err(stderr_tail(&mut child)),
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => break Err(e.to_string()),
        }
    };
    let _ = reader.join();
    match result {
        Ok(()) => {
            std::fs::rename(&tmp, out).map_err(|e| e.to_string())?;
            progress(1.0);
            Ok(())
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Reduces mono s16le PCM to one u8 peak per bucket.
pub fn peaks_from_pcm(mut pcm: impl Read, samples_per_peak: usize) -> std::io::Result<Vec<u8>> {
    let mut out = Vec::new();
    let (mut count, mut peak) = (0usize, 0u32);
    let mut feed = |s: i16, out: &mut Vec<u8>| {
        peak = peak.max((s as i32).unsigned_abs().min(32767));
        count += 1;
        if count == samples_per_peak {
            out.push(((peak * 255 + 16383) / 32767) as u8);
            count = 0;
            peak = 0;
        }
    };
    let mut buf = vec![0u8; 64 * 1024];
    let mut leftover: Option<u8> = None;
    loop {
        let n = pcm.read(&mut buf)?;
        if n == 0 {
            break;
        }
        let mut i = 0;
        if let Some(lo) = leftover.take() {
            feed(i16::from_le_bytes([lo, buf[0]]), &mut out);
            i = 1;
        }
        while i + 1 < n {
            feed(i16::from_le_bytes([buf[i], buf[i + 1]]), &mut out);
            i += 2;
        }
        if i < n {
            leftover = Some(buf[i]);
        }
    }
    if count > 0 {
        out.push(((peak * 255 + 16383) / 32767) as u8);
    }
    Ok(out)
}

pub fn waveform(ffmpeg: &Path, input: &Path, out: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let mut child = background(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i"])
        .arg(input)
        .args(["-map", "0:a:0", "-ac", "1", "-ar", &PEAK_SAMPLE_RATE.to_string(), "-f", "s16le", "-acodec", "pcm_s16le", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("could not start ffmpeg: {e}"))?;
    let stdout = child.stdout.take().expect("piped stdout");
    let per = (PEAK_SAMPLE_RATE / PEAKS_PER_SEC) as usize;
    let reader = std::thread::spawn(move || peaks_from_pcm(stdout, per));
    let ok = wait_cancellable(&mut child, cancel)?;
    let peaks = reader.join().map_err(|_| "peak reader panicked".to_string())?.map_err(|e| e.to_string())?;
    if !ok || peaks.is_empty() {
        return Err("no audio decoded".into());
    }
    let tmp = tmp_path(out);
    std::fs::File::create(&tmp).and_then(|mut f| f.write_all(&peaks)).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, out).map_err(|e| e.to_string())
}

pub fn thumbnail(ffmpeg: &Path, input: &Path, out: &Path, duration_sec: f64) -> Result<(), String> {
    let at = (duration_sec * 0.1).clamp(0.0, 1.0);
    let tmp = tmp_path(out);
    let status = hidden(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-ss", &format!("{at:.3}"), "-i"])
        .arg(input)
        .args(["-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "4", "-f", "image2", "-c:v", "mjpeg"])
        .arg(&tmp)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() && tmp.exists() {
        std::fs::rename(&tmp, out).map_err(|e| e.to_string())
    } else {
        let _ = std::fs::remove_file(&tmp);
        Err("thumbnail extraction failed".into())
    }
}

#[cfg(test)]
mod tests {
    use super::peaks_from_pcm;

    #[test]
    fn peaks_handle_odd_chunk_boundaries() {
        let samples: Vec<i16> = (0..250).map(|i| if i == 120 { -32768 } else { (i % 10) as i16 * 100 }).collect();
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        // A reader that yields 3 bytes at a time to split samples across reads.
        struct Drip(Vec<u8>, usize);
        impl std::io::Read for Drip {
            fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
                let n = (self.0.len() - self.1).min(3).min(b.len());
                b[..n].copy_from_slice(&self.0[self.1..self.1 + n]);
                self.1 += n;
                Ok(n)
            }
        }
        let p = peaks_from_pcm(Drip(bytes, 0), 100).unwrap();
        assert_eq!(p.len(), 3);
        assert_eq!(p[1], 255);
        assert!(p[0] < 10);
    }
}
