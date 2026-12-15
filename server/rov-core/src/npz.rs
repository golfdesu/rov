//! Minimal reader for the `.meta.npz` file next to the ONNX model (little-endian `f4` and `U` arrays only).

use anyhow::{Context, Result, anyhow, bail};
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

#[derive(Debug, Clone)]
pub enum NpyArray {
    F32 { shape: Vec<usize>, data: Vec<f32> },
    Str(Vec<String>),
}

impl NpyArray {
    pub fn f32(&self) -> Result<(&[usize], &[f32])> {
        match self {
            NpyArray::F32 { shape, data } => Ok((shape, data)),
            NpyArray::Str(_) => Err(anyhow!("expected a float32 array")),
        }
    }
}

fn header_value<'a>(header: &'a str, key: &str) -> Result<&'a str> {
    let pat = format!("'{key}':");
    let start = header.find(&pat).with_context(|| format!("npy header has no {key}"))? + pat.len();
    Ok(header[start..].trim_start())
}

pub fn parse_npy(bytes: &[u8]) -> Result<NpyArray> {
    if bytes.len() < 10 || &bytes[..6] != b"\x93NUMPY" {
        bail!("not an npy file");
    }
    let (hlen, hstart) = match bytes[6] {
        1 => (u16::from_le_bytes([bytes[8], bytes[9]]) as usize, 10),
        2 | 3 => (u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize, 12),
        v => bail!("unsupported npy version {v}"),
    };
    let header = std::str::from_utf8(&bytes[hstart..hstart + hlen])?;
    let body = &bytes[hstart + hlen..];
    let descr_raw = header_value(header, "descr")?;
    let descr = descr_raw[1..].split('\'').next().unwrap_or_default();
    if header_value(header, "fortran_order")?.starts_with("True") {
        bail!("fortran order not supported");
    }
    let shape_raw = header_value(header, "shape")?;
    let shape_txt = &shape_raw[1..shape_raw.find(')').context("bad shape")?];
    let shape: Vec<usize> =
        shape_txt.split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::parse).collect::<Result<_, _>>()?;
    let count: usize = shape.iter().product();
    if descr == "<f4" {
        let data = body[..count * 4].as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes(*c)).collect();
        Ok(NpyArray::F32 { shape, data })
    } else if let Some(width) = descr.strip_prefix("<U") {
        let width: usize = width.parse()?;
        let mut out = Vec::with_capacity(count);
        for item in body[..count * width * 4].chunks_exact(width * 4) {
            let s: String = item
                .as_chunks::<4>()
                .0
                .iter()
                .map(|c| u32::from_le_bytes(*c))
                .take_while(|&cp| cp != 0)
                .map(|cp| char::from_u32(cp).unwrap_or('\u{fffd}'))
                .collect();
            out.push(s);
        }
        Ok(NpyArray::Str(out))
    } else {
        bail!("unsupported npy dtype {descr}")
    }
}

pub fn load_npz(path: &Path) -> Result<HashMap<String, NpyArray>> {
    let file = std::fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut zip = zip::ZipArchive::new(file)?;
    let mut out = HashMap::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let name = entry.name()?.trim_end_matches(".npy").to_string();
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf)?;
        out.insert(name, parse_npy(&buf)?);
    }
    Ok(out)
}
