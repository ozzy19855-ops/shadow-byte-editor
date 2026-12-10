pub mod anim;
pub mod ass;
pub mod fonts;

use crate::process::hidden;
use std::path::{Path, PathBuf};
use std::process::Stdio;

/// Quotes a path for an ffmpeg filter option (`ass=filename=...`), including
/// the `C\:` escape Windows drive letters need.
pub fn filter_path(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/").replace(':', "\\:").replace('\'', "\\\\\\'");
    format!("'{s}'")
}

/// Directory holding the bundled TTFs: the resource dir in builds, the source tree in dev and tests.
pub fn fonts_dir(resource_dir: Option<PathBuf>) -> PathBuf {
    if let Some(d) = resource_dir.map(|r| r.join("fonts")).filter(|d| d.is_dir()) {
        return d;
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/assets/fonts")
}

/// Canvas size and rate for a libass render.
#[derive(Debug, Clone, Copy)]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    pub fps: (u32, u32),
}

/// Renders one frame of an .ass script over black with libass, for A/B checks against the preview.
pub fn render_frame(ffmpeg: &Path, ass: &Path, fonts: &Path, raster: Raster, frame: i64, out: &Path) -> Result<(), String> {
    let Raster { width: w, height: h, fps } = raster;
    let rate = format!("{}/{}", fps.0, fps.1);
    let dur = (frame + 2) as f64 * fps.1 as f64 / fps.0 as f64;
    let vf = format!(
        "trim=start_frame={frame}:end_frame={},ass=filename={}:fontsdir={}",
        frame + 1,
        filter_path(ass),
        filter_path(fonts)
    );
    let output = hidden(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-f", "lavfi", "-i"])
        .arg(format!("color=c=black:s={w}x{h}:r={rate}:d={dur:.4}"))
        .args(["-vf", &vf, "-frames:v", "1", "-update", "1"])
        .arg(out)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() && out.exists() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).lines().last().unwrap_or("libass render failed").to_string())
    }
}
