use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "__pycache__",
    "dist",
    ".next",
    ".turbo",
];

const MAX_READ_BYTES: u64 = 10 * 1024 * 1024;
const MAX_SEARCH_VISITED: usize = 6000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub extension: Option<String>,
    pub size_bytes: Option<u64>,
    pub modified_at: Option<i64>,
    pub is_sql: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileReadResult {
    pub path: String,
    pub name: String,
    pub content: String,
    pub modified_at: Option<i64>,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileWriteResult {
    pub path: String,
    pub name: String,
    pub modified_at: Option<i64>,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatResult {
    pub exists: bool,
    pub modified_at: Option<i64>,
    pub size_bytes: Option<u64>,
}

pub fn validate_entry_name(name: &str) -> Result<&str, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err(AppError::Config("Name cannot be empty, '.', or '..'.".to_string()));
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err(AppError::Config(
            "Name cannot contain path separators ('/' or '\\').".to_string(),
        ));
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err(AppError::Config(
            "Name contains invalid Windows filename characters (< > : \" | ? *).".to_string(),
        ));
    }
    Ok(trimmed)
}

fn is_ignored_dir_name(name: &str) -> bool {
    IGNORED_DIRS
        .iter()
        .any(|&ignored| name.eq_ignore_ascii_case(ignored))
}

fn metadata_timestamp(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

fn build_fs_entry(path: &Path, meta: &fs::Metadata) -> FsEntry {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string());
    let is_dir = meta.is_dir();
    let extension = if is_dir {
        None
    } else {
        path.extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
    };
    let is_sql = matches!(extension.as_deref(), Some("sql" | "bqsql"));

    FsEntry {
        name,
        path: path.display().to_string(),
        is_dir,
        extension,
        size_bytes: if is_dir { None } else { Some(meta.len()) },
        modified_at: metadata_timestamp(meta),
        is_sql,
    }
}

pub fn list_directory(dir_path: &Path) -> Result<Vec<FsEntry>, AppError> {
    if !dir_path.exists() {
        return Err(AppError::Config(format!(
            "Folder does not exist: {}",
            dir_path.display()
        )));
    }
    if !dir_path.is_dir() {
        return Err(AppError::Config(format!(
            "Path is not a directory: {}",
            dir_path.display()
        )));
    }

    let read_dir = fs::read_dir(dir_path).map_err(|e| {
        AppError::Internal(format!("Failed reading folder {}: {e}", dir_path.display()))
    })?;

    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        let path = item.path();
        let Ok(meta) = item.metadata() else {
            continue;
        };
        let name = item.file_name().to_string_lossy().into_owned();
        if meta.is_dir() && is_ignored_dir_name(&name) {
            continue;
        }
        entries.push(build_fs_entry(&path, &meta));
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(entries)
}

pub fn search_files(
    root_path: &Path,
    query: &str,
    limit: usize,
) -> Result<Vec<FsEntry>, AppError> {
    if !root_path.is_dir() {
        return Err(AppError::Config(format!(
            "Workspace folder does not exist: {}",
            root_path.display()
        )));
    }
    let needle = query.trim().to_ascii_lowercase();
    let capped = limit.clamp(1, 300);

    let mut queue = VecDeque::new();
    queue.push_back(root_path.to_path_buf());

    let mut visited = 0_usize;
    let mut matches: Vec<(i32, FsEntry)> = Vec::new();

    while let Some(dir) = queue.pop_front() {
        if visited >= MAX_SEARCH_VISITED {
            break;
        }
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for item in rd.flatten() {
            visited += 1;
            if visited >= MAX_SEARCH_VISITED {
                break;
            }
            let path = item.path();
            let Ok(meta) = item.metadata() else {
                continue;
            };
            let name = item.file_name().to_string_lossy().into_owned();
            if meta.is_dir() {
                if !is_ignored_dir_name(&name) {
                    queue.push_back(path.clone());
                }
                if !needle.is_empty() && name.to_ascii_lowercase().contains(&needle) {
                    let entry = build_fs_entry(&path, &meta);
                    matches.push((10, entry));
                }
                continue;
            }

            let rel = path
                .strip_prefix(root_path)
                .unwrap_or(&path)
                .to_string_lossy()
                .to_ascii_lowercase();
            let name_lower = name.to_ascii_lowercase();
            if needle.is_empty() || name_lower.contains(&needle) || rel.contains(&needle) {
                let entry = build_fs_entry(&path, &meta);
                let mut score = if entry.is_sql { 100 } else { 20 };
                if !needle.is_empty() {
                    if name_lower == needle {
                        score += 500;
                    } else if name_lower.starts_with(&needle) {
                        score += 250;
                    } else if name_lower.contains(&needle) {
                        score += 120;
                    }
                }
                matches.push((score, entry));
            }
        }
    }

    matches.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.name.to_ascii_lowercase().cmp(&b.1.name.to_ascii_lowercase()))
    });
    matches.truncate(capped);
    Ok(matches.into_iter().map(|(_, e)| e).collect())
}

pub fn read_file(path: &Path) -> Result<FileReadResult, AppError> {
    if !path.exists() {
        return Err(AppError::Config(format!(
            "File does not exist: {}",
            path.display()
        )));
    }
    if path.is_dir() {
        return Err(AppError::Config(format!(
            "Cannot open a folder as a file: {}",
            path.display()
        )));
    }

    let meta = fs::metadata(path).map_err(|e| {
        AppError::Internal(format!("Failed reading metadata for {}: {e}", path.display()))
    })?;
    if meta.len() > MAX_READ_BYTES {
        return Err(AppError::Config(format!(
            "File '{}' is larger than 10 MiB ({} bytes) and cannot be opened in the SQL editor.",
            path.display(),
            meta.len()
        )));
    }

    let content = fs::read_to_string(path).map_err(|e| {
        AppError::Config(format!(
            "Could not read '{}' as UTF-8 text: {e}",
            path.display()
        ))
    })?;

    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string());

    Ok(FileReadResult {
        path: path.display().to_string(),
        name,
        content,
        modified_at: metadata_timestamp(&meta),
        size_bytes: meta.len(),
    })
}

pub fn write_file(path: &Path, content: &str) -> Result<FileWriteResult, AppError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| {
                AppError::Internal(format!(
                    "Failed creating parent directory {}: {e}",
                    parent.display()
                ))
            })?;
        }
    }

    fs::write(path, content.as_bytes()).map_err(|e| {
        AppError::Internal(format!("Failed writing file {}: {e}", path.display()))
    })?;

    let meta = fs::metadata(path).map_err(|e| {
        AppError::Internal(format!("Failed reading metadata for {}: {e}", path.display()))
    })?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string());

    Ok(FileWriteResult {
        path: path.display().to_string(),
        name,
        modified_at: metadata_timestamp(&meta),
        size_bytes: meta.len(),
    })
}

pub fn create_file(
    parent_dir: &Path,
    name: &str,
    initial_content: &str,
) -> Result<FsEntry, AppError> {
    let valid_name = validate_entry_name(name)?;
    if !parent_dir.is_dir() {
        return Err(AppError::Config(format!(
            "Target directory does not exist: {}",
            parent_dir.display()
        )));
    }

    let target: PathBuf = parent_dir.join(valid_name);
    if target.exists() {
        return Err(AppError::Config(format!(
            "An item named '{valid_name}' already exists in this folder."
        )));
    }

    fs::write(&target, initial_content.as_bytes()).map_err(|e| {
        AppError::Internal(format!("Failed creating file {}: {e}", target.display()))
    })?;
    let meta = fs::metadata(&target).map_err(|e| {
        AppError::Internal(format!("Failed reading new file metadata: {e}"))
    })?;
    Ok(build_fs_entry(&target, &meta))
}

pub fn create_folder(parent_dir: &Path, name: &str) -> Result<FsEntry, AppError> {
    let valid_name = validate_entry_name(name)?;
    if !parent_dir.is_dir() {
        return Err(AppError::Config(format!(
            "Target directory does not exist: {}",
            parent_dir.display()
        )));
    }

    let target: PathBuf = parent_dir.join(valid_name);
    if target.exists() {
        return Err(AppError::Config(format!(
            "An item named '{valid_name}' already exists in this folder."
        )));
    }

    fs::create_dir(&target).map_err(|e| {
        AppError::Internal(format!("Failed creating folder {}: {e}", target.display()))
    })?;
    let meta = fs::metadata(&target).map_err(|e| {
        AppError::Internal(format!("Failed reading new folder metadata: {e}"))
    })?;
    Ok(build_fs_entry(&target, &meta))
}

pub fn rename_entry(old_path: &Path, new_name: &str) -> Result<FsEntry, AppError> {
    let valid_name = validate_entry_name(new_name)?;
    if !old_path.exists() {
        return Err(AppError::Config(format!(
            "Item no longer exists: {}",
            old_path.display()
        )));
    }
    let parent = old_path.parent().ok_or_else(|| {
        AppError::Config("Cannot rename root drive or path without parent.".to_string())
    })?;
    let target = parent.join(valid_name);
    if target == old_path {
        let meta = fs::metadata(old_path).map_err(|e| AppError::Internal(e.to_string()))?;
        return Ok(build_fs_entry(old_path, &meta));
    }
    // Note: on case-insensitive Windows NTFS, renaming `foo.sql` -> `Foo.sql` has `target.exists() == true`
    // while referring to the same entry; allow case-only rename when lowercase names match!
    let same_ci_name = old_path
        .file_name()
        .map(|n| n.to_string_lossy().eq_ignore_ascii_case(valid_name))
        .unwrap_or(false);
    if target.exists() && !same_ci_name {
        return Err(AppError::Config(format!(
            "Cannot rename: '{valid_name}' already exists."
        )));
    }

    fs::rename(old_path, &target).map_err(|e| {
        AppError::Internal(format!(
            "Failed renaming {} to {}: {e}",
            old_path.display(),
            target.display()
        ))
    })?;

    let meta = fs::metadata(&target).map_err(|e| {
        AppError::Internal(format!("Failed reading renamed metadata: {e}"))
    })?;
    Ok(build_fs_entry(&target, &meta))
}

pub fn move_entry(source_path: &Path, target_dir: &Path) -> Result<FsEntry, AppError> {
    if !source_path.exists() {
        return Err(AppError::Config(format!(
            "Item no longer exists: {}",
            source_path.display()
        )));
    }
    if !target_dir.is_dir() {
        return Err(AppError::Config(format!(
            "Destination folder does not exist: {}",
            target_dir.display()
        )));
    }

    let file_name = source_path.file_name().ok_or_else(|| {
        AppError::Config("Cannot move root drive or path without filename.".to_string())
    })?;

    let canon_source = fs::canonicalize(source_path).unwrap_or_else(|_| source_path.to_path_buf());
    let canon_target = fs::canonicalize(target_dir).unwrap_or_else(|_| target_dir.to_path_buf());

    if let Some(parent) = canon_source.parent() {
        if parent == canon_target {
            let meta = fs::metadata(source_path).map_err(|e| AppError::Internal(e.to_string()))?;
            return Ok(build_fs_entry(source_path, &meta));
        }
    }

    if source_path.is_dir() && (canon_target == canon_source || canon_target.starts_with(&canon_source)) {
        return Err(AppError::Config(
            "Cannot move a folder into itself or one of its sub-folders.".to_string(),
        ));
    }

    let dest = target_dir.join(file_name);
    if dest.exists() {
        return Err(AppError::Config(format!(
            "An item named '{}' already exists in the destination folder.",
            file_name.to_string_lossy()
        )));
    }

    fs::rename(source_path, &dest).map_err(|e| {
        AppError::Internal(format!(
            "Failed moving {} to {}: {e}",
            source_path.display(),
            dest.display()
        ))
    })?;

    let meta = fs::metadata(&dest).map_err(|e| {
        AppError::Internal(format!("Failed reading moved entry metadata: {e}"))
    })?;
    Ok(build_fs_entry(&dest, &meta))
}

pub fn delete_entry(path: &Path) -> Result<(), AppError> {
    if !path.exists() {
        return Ok(());
    }
    if path.is_dir() {
        fs::remove_dir_all(path).map_err(|e| {
            AppError::Internal(format!("Failed deleting folder {}: {e}", path.display()))
        })?;
    } else {
        fs::remove_file(path).map_err(|e| {
            AppError::Internal(format!("Failed deleting file {}: {e}", path.display()))
        })?;
    }
    Ok(())
}

pub fn stat_file(path: &Path) -> Result<FileStatResult, AppError> {
    if !path.exists() {
        return Ok(FileStatResult {
            exists: false,
            modified_at: None,
            size_bytes: None,
        });
    }
    let meta = fs::metadata(path).map_err(|e| {
        AppError::Internal(format!("Failed reading file metadata: {e}"))
    })?;
    Ok(FileStatResult {
        exists: true,
        modified_at: metadata_timestamp(&meta),
        size_bytes: if meta.is_dir() { None } else { Some(meta.len()) },
    })
}

pub fn reveal_in_explorer(path: &Path) -> Result<(), AppError> {
    if !path.exists() {
        return Err(AppError::Config(format!(
            "Path does not exist: {}",
            path.display()
        )));
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer.exe");
        if path.is_file() {
            cmd.arg(format!("/select,{}", path.display()));
        } else {
            cmd.arg(path);
        }
        cmd.spawn().map_err(|e| {
            AppError::Internal(format!("Failed launching Windows Explorer: {e}"))
        })?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn make_temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("betterquery_fs_test_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).expect("create temp root");
        dir
    }

    #[test]
    fn validates_entry_names() {
        assert!(validate_entry_name("daily_revenue.sql").is_ok());
        assert!(validate_entry_name("").is_err());
        assert!(validate_entry_name("..").is_err());
        assert!(validate_entry_name("foo/bar.sql").is_err());
        assert!(validate_entry_name(r"foo\bar.sql").is_err());
        assert!(validate_entry_name("bad:name.sql").is_err());
    }

    #[test]
    fn lists_folders_first_skips_ignored_and_supports_crud_and_search() {
        let root = make_temp_root();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();

        let models_dir = create_folder(&root, "models").expect("create models dir");
        assert!(models_dir.is_dir);

        let f1 = create_file(&root, "zebra.sql", "SELECT 1;").expect("create zebra");
        assert!(f1.is_sql);

        let f2 = create_file(Path::new(&models_dir.path), "revenue.sql", "SELECT 2;")
            .expect("create revenue");
        let _notes = create_file(&root, "notes.txt", "hello").expect("create notes");

        // Duplicate rejected
        assert!(create_file(&root, "zebra.sql", "x").is_err());
        assert!(create_folder(&root, "models").is_err());

        let root_entries = list_directory(&root).expect("list root");
        assert_eq!(root_entries.len(), 3); // models/, notes.txt, zebra.sql (.git & node_modules skipped)
        assert!(root_entries[0].is_dir);
        assert_eq!(root_entries[0].name, "models");
        assert_eq!(root_entries[1].name, "notes.txt");
        assert_eq!(root_entries[2].name, "zebra.sql");

        // Write & Read
        write_file(Path::new(&f2.path), "SELECT 42 AS answer;").expect("write");
        let read = read_file(Path::new(&f2.path)).expect("read");
        assert_eq!(read.content, "SELECT 42 AS answer;");

        // Rename & Duplicate Refusal
        let renamed = rename_entry(Path::new(&f1.path), "alpha.sql").expect("rename");
        assert_eq!(renamed.name, "alpha.sql");
        assert!(rename_entry(Path::new(&renamed.path), "notes.txt").is_err());

        // Search
        let hits = search_files(&root, "rev", 20).expect("search");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].name, "revenue.sql");

        // Stat & Delete
        assert!(stat_file(Path::new(&renamed.path)).unwrap().exists);
        delete_entry(Path::new(&renamed.path)).expect("delete file");
        assert!(!stat_file(Path::new(&renamed.path)).unwrap().exists);
        delete_entry(Path::new(&models_dir.path)).expect("delete folder");
        assert!(!Path::new(&models_dir.path).exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn moves_files_and_folders_with_cycle_and_collision_checks() {
        let root = make_temp_root();
        let src_dir = create_folder(&root, "src").unwrap();
        let dst_dir = create_folder(&root, "dst").unwrap();
        let nested_dir = create_folder(Path::new(&dst_dir.path), "nested").unwrap();
        let file = create_file(Path::new(&src_dir.path), "query.sql", "SELECT 1;").unwrap();

        // Moving file into dst succeeds
        let moved_file = move_entry(Path::new(&file.path), Path::new(&dst_dir.path)).expect("move file");
        assert!(!Path::new(&file.path).exists());
        assert!(Path::new(&moved_file.path).exists());

        // Collision check
        let dup = create_file(Path::new(&src_dir.path), "query.sql", "SELECT 2;").unwrap();
        assert!(move_entry(Path::new(&dup.path), Path::new(&dst_dir.path)).is_err());

        // Moving folder into itself or child is rejected
        assert!(move_entry(Path::new(&dst_dir.path), Path::new(&dst_dir.path)).is_err());
        assert!(move_entry(Path::new(&dst_dir.path), Path::new(&nested_dir.path)).is_err());

        // Moving dst into src succeeds
        let moved_dir = move_entry(Path::new(&dst_dir.path), Path::new(&src_dir.path)).expect("move folder");
        assert!(Path::new(&moved_dir.path).join("nested").is_dir());
        assert!(Path::new(&moved_dir.path).join("query.sql").is_file());

        let _ = fs::remove_dir_all(&root);
    }
}
