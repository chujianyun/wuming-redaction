//! Lossless metadata (EXIF / XMP / IPTC / text chunks) stripper for embedded JPEG and PNG images.
//! Drops privacy-sensitive camera, GPS, author, and software metadata without re-encoding pixels.

/// Strips privacy-sensitive metadata segments from JPEG (`APP1`, `APP13`, `COM`) and PNG
/// (`eXIf`, `tEXt`, `zTXt`, `iTXt`, `tIME`) images while preserving image pixels and color profiles.
/// Returns `(output_bytes, stripped_any)`.
pub fn strip_image_metadata(part_name: &str, data: &[u8]) -> (Vec<u8>, bool) {
    let lower = part_name.to_ascii_lowercase();
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") || data.starts_with(&[0xFF, 0xD8]) {
        if let Some((out, stripped)) = strip_jpeg_metadata(data) {
            return (out, stripped);
        }
    } else if lower.ends_with(".png") || data.starts_with(PNG_MAGIC) {
        if let Some((out, stripped)) = strip_png_metadata(data) {
            return (out, stripped);
        }
    }
    (data.to_vec(), false)
}

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

fn strip_jpeg_metadata(data: &[u8]) -> Option<(Vec<u8>, bool)> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&[0xFF, 0xD8]);
    let mut pos = 2usize;
    let mut stripped = false;

    while pos < data.len() {
        // Expect marker prefix 0xFF (skip fill bytes)
        if data[pos] != 0xFF {
            // Unexpected raw bytes; copy remainder verbatim to avoid corrupting JPEG.
            out.extend_from_slice(&data[pos..]);
            return Some((out, stripped));
        }
        let marker_start = pos;
        while pos < data.len() && data[pos] == 0xFF {
            pos += 1;
        }
        if pos >= data.len() {
            out.extend_from_slice(&data[marker_start..]);
            break;
        }
        let marker = data[pos];
        pos += 1;

        // Start of Scan (0xDA) or End of Image (0xD9): copy remainder untouched.
        if marker == 0xDA || marker == 0xD9 {
            out.extend_from_slice(&data[marker_start..]);
            return Some((out, stripped));
        }

        // Standalone markers without length field (RST0..RST7, TEM, SOI).
        if matches!(marker, 0x01 | 0xD0..=0xD8) {
            out.extend_from_slice(&data[marker_start..pos]);
            continue;
        }

        if pos + 2 > data.len() {
            out.extend_from_slice(&data[marker_start..]);
            return Some((out, stripped));
        }
        let seg_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > data.len() {
            out.extend_from_slice(&data[marker_start..]);
            return Some((out, stripped));
        }
        let seg_end = pos + seg_len;

        // Drop APP1 (EXIF / XMP), APP13 (IPTC / Photoshop IRB), and COM (comments).
        // Preserve APP0 (JFIF), APP2 (ICC_PROFILE), APP14 (Adobe color transform), etc.
        let should_drop = matches!(marker, 0xE1 | 0xED | 0xFE);
        if should_drop {
            stripped = true;
        } else {
            out.extend_from_slice(&data[marker_start..seg_end]);
        }
        pos = seg_end;
    }

    Some((out, stripped))
}

fn strip_png_metadata(data: &[u8]) -> Option<(Vec<u8>, bool)> {
    if data.len() < 8 || &data[..8] != PNG_MAGIC {
        return None;
    }
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(PNG_MAGIC);
    let mut pos = 8usize;
    let mut stripped = false;

    while pos + 12 <= data.len() {
        let chunk_len = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        let chunk_type = &data[pos + 4..pos + 8];
        let total = 12usize.checked_add(chunk_len)?;
        if pos + total > data.len() {
            return None;
        }
        let should_drop = matches!(
            chunk_type,
            b"eXIf" | b"tEXt" | b"zTXt" | b"iTXt" | b"tIME"
        );
        if should_drop {
            stripped = true;
        } else {
            out.extend_from_slice(&data[pos..pos + total]);
        }
        pos += total;
        if chunk_type == b"IEND" {
            break;
        }
    }

    if pos < data.len() {
        out.extend_from_slice(&data[pos..]);
    }
    Some((out, stripped))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_jpeg_exif_and_comment_while_preserving_image_scan() {
        let mut jpg = Vec::new();
        jpg.extend_from_slice(&[0xFF, 0xD8]); // SOI
        // APP0 (keep)
        jpg.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x07, b'J', b'F', b'I', b'F', 0x00]);
        // APP1 EXIF (drop)
        let exif = b"Exif\0\0GPS:30.27,120.15;Author=ZhangSan";
        let exif_len = (exif.len() + 2) as u16;
        jpg.extend_from_slice(&[0xFF, 0xE1]);
        jpg.extend_from_slice(&exif_len.to_be_bytes());
        jpg.extend_from_slice(exif);
        // COM (drop)
        let com = b"Created by Wang";
        let com_len = (com.len() + 2) as u16;
        jpg.extend_from_slice(&[0xFF, 0xFE]);
        jpg.extend_from_slice(&com_len.to_be_bytes());
        jpg.extend_from_slice(com);
        // SOS + dummy payload + EOI (keep)
        jpg.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x04, 0x01, 0x02, 0xAA, 0xBB, 0xFF, 0xD9]);

        let (cleaned, stripped) = strip_image_metadata("word/media/image1.jpg", &jpg);
        assert!(stripped);
        assert!(!cleaned.windows(8).any(|w| w == b"ZhangSan"));
        assert!(!cleaned.windows(4).any(|w| w == b"Wang"));
        assert!(cleaned.starts_with(&[0xFF, 0xD8, 0xFF, 0xE0]));
        assert!(cleaned.ends_with(&[0xAA, 0xBB, 0xFF, 0xD9]));
    }

    #[test]
    fn strips_png_text_and_exif_chunks_while_preserving_ihdr_idat_iend() {
        fn chunk(ctype: &[u8; 4], payload: &[u8]) -> Vec<u8> {
            let mut v = Vec::new();
            v.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            v.extend_from_slice(ctype);
            v.extend_from_slice(payload);
            v.extend_from_slice(&[0, 0, 0, 0]); // dummy CRC for structural test
            v
        }

        let mut png = Vec::new();
        png.extend_from_slice(PNG_MAGIC);
        png.extend_from_slice(&chunk(b"IHDR", &[0; 13]));
        png.extend_from_slice(&chunk(b"tEXt", b"Author\0ZhangSan"));
        png.extend_from_slice(&chunk(b"eXIf", b"GPSDataSecret"));
        png.extend_from_slice(&chunk(b"IDAT", &[1, 2, 3, 4]));
        png.extend_from_slice(&chunk(b"IEND", &[]));

        let (cleaned, stripped) = strip_image_metadata("ppt/media/image1.png", &png);
        assert!(stripped);
        assert!(!cleaned.windows(8).any(|w| w == b"ZhangSan"));
        assert!(!cleaned.windows(6).any(|w| w == b"Secret"));
        assert!(cleaned.windows(4).any(|w| w == b"IHDR"));
        assert!(cleaned.windows(4).any(|w| w == b"IDAT"));
        assert!(cleaned.windows(4).any(|w| w == b"IEND"));
    }
}
