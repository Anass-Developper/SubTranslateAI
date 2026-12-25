//! Décode la piste audio d'un fichier vidéo ou audio en 16 kHz mono.
//!
//! Media Foundation fait partie de Windows, et `afconvert` de macOS : aucun décodeur n'est à
//! distribuer.

use crate::say;
use anyhow::Result;
use std::path::Path;

pub const EXTENSIONS: &[&str] =
    &["mp4", "m4v", "mkv", "webm", "mov", "avi", "wmv", "ts", "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "wma"];

/// Appelle `block` avec chaque bloc décodé et l'avancement (0 à 1). `block` renvoie
/// `false` pour arrêter.
#[cfg(windows)]
pub fn decode(path: &Path, mut block: impl FnMut(&[i16], f32) -> bool) -> Result<()> {
    use anyhow::Context;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};
    use windows::core::HSTRING;

    struct Session;
    impl Drop for Session {
        fn drop(&mut self) {
            unsafe {
                MFShutdown().ok();
                CoUninitialize();
            }
        }
    }

    const AUDIO: u32 = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        if let Err(error) = MFStartup(MF_VERSION, MFSTARTUP_LITE) {
            CoUninitialize();
            return Err(error).with_context(|| say!("Le décodeur multimédia de Windows est indisponible.", "The Windows media decoder is unavailable."));
        }
        let _session = Session;
        let reader = MFCreateSourceReaderFromURL(&HSTRING::from(path.as_os_str()), None)
            .with_context(|| say!("Windows ne sait pas ouvrir ce fichier.", "Windows cannot open this file."))?;
        reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
        reader.SetStreamSelection(AUDIO, true).with_context(|| say!("Ce fichier n'a pas de piste audio.", "This file has no audio track."))?;
        let wanted = MFCreateMediaType()?;
        wanted.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
        wanted.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_PCM)?;
        wanted.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
        wanted.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 1)?;
        wanted.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, crate::asr::RATE as u32)?;
        wanted.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 2)?;
        wanted.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, crate::asr::RATE as u32 * 2)?;
        wanted.SetUINT32(&MF_MT_ALL_SAMPLES_INDEPENDENT, 1)?;
        reader
            .SetCurrentMediaType(AUDIO, None, &wanted)
            .with_context(|| say!("Windows n'a pas de décodeur pour l'audio de ce fichier.", "Windows has no decoder for this file's audio."))?;
        let duration = reader
            .GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION)
            .ok()
            .and_then(|v| u64::try_from(&v).ok())
            .unwrap_or(0);

        let mut written = 0usize;
        loop {
            let (mut flags, mut time, mut sample) = (0u32, 0i64, None);
            reader
                .ReadSample(AUDIO, 0, None, Some(&mut flags), Some(&mut time), Some(&mut sample))
                .with_context(|| say!("Lecture de l'audio interrompue.", "Reading the audio was interrupted."))?;
            if let Some(sample) = sample {
                // Un trou dans la piste (montage, début décalé) est comblé par du silence,
                // sinon tous les sous-titres suivants seraient en avance.
                let expected = (time.max(0) as u64 * crate::asr::RATE as u64 / 10_000_000) as usize;
                if expected > written + crate::asr::RATE / 10 {
                    let gap = vec![0i16; expected - written];
                    written = expected;
                    if !block(&gap, 0.0) {
                        return Ok(());
                    }
                }
                let buffer = sample.ConvertToContiguousBuffer()?;
                let (mut data, mut length) = (std::ptr::null_mut(), 0);
                buffer.Lock(&mut data, None, Some(&mut length))?;
                let samples: Vec<i16> = std::slice::from_raw_parts(data, length as usize)
                    .chunks_exact(2)
                    .map(|b| i16::from_le_bytes([b[0], b[1]]))
                    .collect();
                buffer.Unlock()?;
                written += samples.len();
                let progress = if duration > 0 { (time as f32 / duration as f32).clamp(0.0, 1.0) } else { 0.0 };
                if !block(&samples, progress) {
                    return Ok(());
                }
            }
            if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                return Ok(());
            }
        }
    }
}

/// `afconvert` écrit un fichier WAV temporaire, lu ensuite par blocs.
#[cfg(target_os = "macos")]
pub fn decode(path: &Path, mut block: impl FnMut(&[i16], f32) -> bool) -> Result<()> {
    use anyhow::{Context, bail};
    use std::io::Read;

    struct Temporary(std::path::PathBuf);
    impl Drop for Temporary {
        fn drop(&mut self) {
            std::fs::remove_file(&self.0).ok();
        }
    }

    let name = format!("subtranslate-{}-{:x}.wav", std::process::id(), rand::random::<u64>());
    let wav = Temporary(std::env::temp_dir().join(name));
    // Un chemin absolu ne peut pas être pris pour une option.
    let source = std::path::absolute(path)?;
    let convert = |mix: &[&str]| {
        std::process::Command::new("/usr/bin/afconvert")
            .args(["-f", "WAVE", "-d", &format!("LEI16@{}", crate::asr::RATE), "-c", "1"])
            .args(mix)
            .arg(&source)
            .arg(&wav.0)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|status| status.success())
            .with_context(|| say!("Le décodeur audio de macOS est indisponible.", "The macOS audio decoder is unavailable."))
    };
    // Mélanger les voies est refusé pour un son déjà mono.
    if !convert(&["--mix"])? && !convert(&[])? {
        bail!(
            "{}",
            say!(
                "macOS ne sait pas lire l'audio de ce fichier. Les formats MP4, MOV, M4A, MP3, WAV et FLAC marchent.",
                "macOS cannot read this file's audio. MP4, MOV, M4A, MP3, WAV and FLAC files work."
            )
        );
    }
    let mut file = std::io::BufReader::new(std::fs::File::open(&wav.0)?);
    let mut header = [0u8; 12];
    file.read_exact(&mut header)?;
    let length = loop {
        let mut chunk = [0u8; 8];
        file.read_exact(&mut chunk)?;
        let size = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as u64;
        if &chunk[..4] == b"data" {
            break size;
        }
        // Les blocs sont alignés sur deux octets.
        std::io::copy(&mut file.by_ref().take(size + size % 2), &mut std::io::sink())?;
    };
    let mut audio = file.take(length);
    let mut read = 0u64;
    loop {
        let mut bytes = Vec::with_capacity(1 << 16);
        audio.by_ref().take(1 << 16).read_to_end(&mut bytes)?;
        if bytes.is_empty() {
            return Ok(());
        }
        read += bytes.len() as u64;
        let samples: Vec<i16> = bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        if !block(&samples, (read as f32 / length.max(1) as f32).min(1.0)) {
            return Ok(());
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn decode(_: &Path, _: impl FnMut(&[i16], f32) -> bool) -> Result<()> {
    anyhow::bail!("{}", say!("La transcription de fichiers n'est disponible que sous Windows et macOS.", "File transcription is only available on Windows and macOS."))
}

#[cfg(all(test, any(windows, target_os = "macos")))]
mod tests {
    use super::*;

    #[test]
    fn decodes_and_rejects() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("é 你.wav");
        std::fs::write(&path, crate::asr::wav(&vec![1000i16; 32_000])).unwrap();
        let mut total = 0;
        decode(&path, |s, _| {
            total += s.len();
            true
        })
        .unwrap();
        // Un convertisseur peut arrondir la durée de quelques échantillons.
        assert!((31_900..=32_100).contains(&total), "{total}");
        let text = dir.path().join("x.mp4");
        std::fs::write(&text, "pas une vidéo").unwrap();
        assert!(decode(&text, |_, _| true).is_err());
    }
}
