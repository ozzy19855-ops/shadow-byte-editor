//! `.sbeproj` persistence: typed validation on load and save, atomic writes,
//! and a one-deep `.bak` of the previous version.

use crate::error::{AppError, AppResult};
use crate::model::Project;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const EXTENSION: &str = "sbeproj";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedProject {
    pub path: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub title: String,
    pub updated_at: String,
    #[serde(default)]
    pub path: String,
}

fn slug(title: &str) -> String {
    let s: String = title
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
        .collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    if s.is_empty() { "project".into() } else { s.chars().take(48).collect() }
}

pub fn default_path(projects_dir: &Path, project: &Project) -> PathBuf {
    let short: String = project.id.chars().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect();
    projects_dir.join(format!("{}-{}.{EXTENSION}", slug(&project.title), short))
}

fn check_extension(path: &Path) -> AppResult<()> {
    match path.extension().and_then(|e| e.to_str()) {
        Some(e) if e.eq_ignore_ascii_case(EXTENSION) => Ok(()),
        _ => Err(AppError::Invalid(format!("expected a .{EXTENSION} file"))),
    }
}

pub fn write_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("{EXTENSION}.tmp"));
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    if path.exists() {
        let _ = fs::copy(path, path.with_extension(format!("{EXTENSION}.bak")));
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

pub fn save(mut project: Project, path: &Path) -> AppResult<SavedProject> {
    check_extension(path)?;
    project.validate().map_err(AppError::Invalid)?;
    project.updated_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let bytes = serde_json::to_vec(&project)?;
    write_atomic(path, &bytes)?;
    Ok(SavedProject { path: path.to_string_lossy().into_owned(), updated_at: project.updated_at })
}

pub fn load(path: &Path) -> AppResult<Project> {
    check_extension(path)?;
    let bytes = fs::read(path)?;
    let project: Project = serde_json::from_slice(&bytes)?;
    project.validate().map_err(AppError::Invalid)?;
    Ok(project)
}

pub fn list(dir: &Path) -> AppResult<Vec<ProjectSummary>> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else { return Ok(out) };
    for entry in entries.flatten() {
        let path = entry.path();
        if check_extension(&path).is_err() {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else { continue };
        if let Ok(mut s) = serde_json::from_slice::<ProjectSummary>(&bytes) {
            s.path = path.to_string_lossy().into_owned();
            out.push(s);
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_titles() {
        assert_eq!(slug("My  Vlog #12!"), "my-vlog-12");
        assert_eq!(slug("***"), "project");
    }
}
