//! Catalogue des modèles et téléchargement vérifié.

use crate::say;
use anyhow::{Context, Result, bail};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Translate,
    Listen,
}

#[derive(Debug, Serialize)]
pub struct File {
    pub name: &'static str,
    #[serde(skip)]
    pub url: &'static str,
    pub bytes: u64,
    #[serde(skip)]
    pub sha256: &'static str,
}

#[derive(Debug, Serialize)]
pub struct Model {
    pub id: &'static str,
    pub kind: Kind,
    pub name: &'static str,
    pub license: &'static str,
    /// Mémoire vidéo mesurée en fonctionnement.
    pub vram_mb: u32,
    pub files: &'static [File],
}

impl Model {
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.bytes).sum()
    }
    pub fn installed(&self, dir: &Path) -> bool {
        self.files.iter().all(|f| std::fs::metadata(dir.join(f.name)).is_ok_and(|m| m.len() == f.bytes))
    }
    pub fn weights(&self, dir: &Path) -> PathBuf {
        dir.join(self.files[0].name)
    }
    pub fn projector(&self, dir: &Path) -> Option<PathBuf> {
        self.files.get(1).map(|f| dir.join(f.name))
    }
}

pub const MODELS: &[Model] = &[
    Model {
        id: "hy-mt3-1.8b",
        kind: Kind::Translate,
        name: "Hy-MT3 1.8B",
        license: "Apache-2.0",
        vram_mb: 2000,
        files: &[File {
            name: "Hy-MT3-1.8B-Q4_K_M.gguf",
            url: "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/Hy-MT3-1.8B-Q4_K_M.gguf",
            bytes: 1_348_432_160,
            sha256: "bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942",
        }],
    },
    Model {
        id: "hy-mt3-7b",
        kind: Kind::Translate,
        name: "Hy-MT3 7B",
        license: "Apache-2.0",
        vram_mb: 6100,
        files: &[File {
            name: "Hy-MT3-7B-Q4_K_M.gguf",
            url: "https://huggingface.co/tencent/Hy-MT3-7B-GGUF/resolve/main/Hy-MT3-7B-Q4_K_M.gguf",
            bytes: 5_145_531_232,
            sha256: "e08a5098918c6615e1a84fbe714637237bfdc832e17761bdde4bb65878eb17c9",
        }],
    },
    Model {
        id: "qwen3-asr-0.6b",
        kind: Kind::Listen,
        name: "Qwen3-ASR 0.6B",
        license: "Apache-2.0",
        vram_mb: 2400,
        files: &[
            File {
                name: "Qwen3-ASR-0.6B-Q8_0.gguf",
                url: "https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/Qwen3-ASR-0.6B-Q8_0.gguf",
                bytes: 804_749_536,
                sha256: "05c9e10cecb37f6fc0cac0e786195dba82f12c15021f0b8a09473dbf3b6f090d",
            },
            File {
                name: "mmproj-Qwen3-ASR-0.6B-Q8_0.gguf",
                url: "https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf",
                bytes: 214_392_544,
                sha256: "3b5e371a03e7d14bc1b5a66f38ff3c5eec3a99b3f96deb72b3814da9adafb16d",
            },
        ],
    },
    Model {
        id: "qwen3-asr-1.7b",
        kind: Kind::Listen,
        name: "Qwen3-ASR 1.7B",
        license: "Apache-2.0",
        vram_mb: 3700,
        files: &[
            File {
                name: "Qwen3-ASR-1.7B-Q8_0.gguf",
                url: "https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/main/Qwen3-ASR-1.7B-Q8_0.gguf",
                bytes: 2_165_035_232,
                sha256: "cd5f5ce9d7c9c03ff47d54d7f2726e63a39e61e3001640c5d08b6e4d3aed1e6d",
            },
            File {
                name: "mmproj-Qwen3-ASR-1.7B-Q8_0.gguf",
                url: "https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/main/mmproj-Qwen3-ASR-1.7B-Q8_0.gguf",
                bytes: 355_709_376,
                sha256: "24eaf9a96fa94fe36ed0c1de68d44cccdb3f2229ee614e5b1b5bab951bc37883",
            },
        ],
    },
];

pub fn get(id: &str) -> Option<&'static Model> {
    MODELS.iter().find(|m| m.id == id)
}

/// Télécharge les fichiers manquants, avec reprise et contrôle d'empreinte.
pub async fn install(http: &reqwest::Client, model: &Model, dir: &Path, progress: impl Fn(u64)) -> Result<()> {
    tokio::fs::create_dir_all(dir).await.with_context(|| say!("création de {}", "creating {}", dir.display()))?;
    let mut base = 0;
    for file in model.files {
        let path = dir.join(file.name);
        if tokio::fs::metadata(&path).await.is_ok_and(|m| m.len() == file.bytes) {
            base += file.bytes;
            progress(base);
            continue;
        }
        fetch(http, file.url, file.bytes, file.sha256, &path, |done| progress(base + done)).await?;
        base += file.bytes;
    }
    Ok(())
}

async fn fetch(http: &reqwest::Client, url: &str, bytes: u64, sha256: &str, path: &Path, progress: impl Fn(u64)) -> Result<()> {
    let part = path.with_extension("part");
    let mut hasher = Sha256::new();
    let mut done = 0u64;
    if let Ok(mut existing) = tokio::fs::File::open(&part).await {
        let mut buffer = vec![0; 1 << 20];
        loop {
            let n = existing.read(&mut buffer).await?;
            if n == 0 {
                break;
            }
            hasher.update(&buffer[..n]);
            done += n as u64;
            progress(done);
        }
    }
    if done > bytes {
        tokio::fs::remove_file(&part).await?;
        bail!("{}", say!("Téléchargement partiel invalide : relance l'installation.", "Invalid partial download: start the installation again."));
    }
    if let Some(free) = free_space(path.parent().unwrap_or(path))
        && free < bytes - done + (200 << 20)
    {
        bail!("{}", say!("Espace disque insuffisant : il manque {} Mo.", "Not enough disk space: {} MB missing.", (bytes - done + (200 << 20) - free) >> 20));
    }
    if done < bytes {
        let mut request = http.get(url);
        if done > 0 {
            request = request.header("range", format!("bytes={done}-"));
        }
        let response = request.send().await?.error_for_status()?;
        let append = done > 0 && response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
        if !append {
            hasher = Sha256::new();
            done = 0;
        }
        let mut out = tokio::fs::OpenOptions::new().create(true).write(true).append(append).truncate(!append).open(&part).await?;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.with_context(|| say!("connexion interrompue, relance pour reprendre", "connection lost, start again to resume"))?;
            out.write_all(&chunk).await?;
            hasher.update(&chunk);
            done += chunk.len() as u64;
            progress(done);
        }
        out.flush().await?;
    }
    let digest = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>();
    if done != bytes || digest != sha256 {
        tokio::fs::remove_file(&part).await.ok();
        bail!("{}", say!("Le fichier reçu ne correspond pas à l'original ; il a été supprimé.", "The downloaded file does not match the original, so it was deleted."));
    }
    tokio::fs::rename(&part, path).await?;
    Ok(())
}

#[cfg(windows)]
pub fn free_space(dir: &Path) -> Option<u64> {
    use windows::{Win32::Storage::FileSystem::GetDiskFreeSpaceExW, core::HSTRING};
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(&HSTRING::from(dir.as_os_str()), Some(&mut free), None, None) }.ok()?;
    Some(free)
}
#[cfg(unix)]
pub fn free_space(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    if unsafe { libc::statvfs(path.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return None;
    }
    let stat = unsafe { stat.assume_init() };
    #[allow(clippy::unnecessary_cast)] // La taille de ces champs dépend du système.
    Some(stat.f_bavail as u64 * stat.f_frsize as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, http::HeaderMap, routing::get};

    const BODY: &[u8] = b"contenu du modele";

    async fn serve() -> String {
        let app = Router::new().route(
            "/f",
            get(|headers: HeaderMap| async move {
                let from = headers.get("range").and_then(|r| r.to_str().ok()?.strip_prefix("bytes=")?.strip_suffix('-')?.parse::<usize>().ok());
                match from {
                    Some(n) => (axum::http::StatusCode::PARTIAL_CONTENT, BODY[n..].to_vec()),
                    None => (axum::http::StatusCode::OK, BODY.to_vec()),
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/f", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        url
    }
    fn sha() -> String {
        Sha256::digest(BODY).iter().map(|b| format!("{b:02x}")).collect()
    }

    #[tokio::test]
    async fn resumes_and_verifies() {
        let (url, dir) = (serve().await, tempfile::tempdir().unwrap());
        let path = dir.path().join("m.gguf");
        std::fs::write(path.with_extension("part"), &BODY[..5]).unwrap();
        fetch(&reqwest::Client::new(), &url, BODY.len() as u64, &sha(), &path, |_| {}).await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), BODY);
    }

    #[tokio::test]
    async fn rejects_a_corrupted_file() {
        let (url, dir) = (serve().await, tempfile::tempdir().unwrap());
        let path = dir.path().join("m.gguf");
        std::fs::write(path.with_extension("part"), b"xxxxx").unwrap();
        assert!(fetch(&reqwest::Client::new(), &url, BODY.len() as u64, &sha(), &path, |_| {}).await.is_err());
        assert!(!path.exists() && !path.with_extension("part").exists());
    }
}
