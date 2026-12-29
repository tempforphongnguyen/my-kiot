use super::model::Bill;
use crate::ApiError;
use axum::http::StatusCode;
use printpdf::{Mm, PdfDocument};
use std::{fs::File, io::BufWriter};

const FONT: &str = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

pub(super) fn failure() -> ApiError {
    ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "PDF_UNAVAILABLE",
        "Không thể tạo PDF bill tạm",
    )
}

fn lines(bill: &Bill) -> Vec<(String, f32)> {
    let mut lines = vec![
        ("KIOT POS · BILL TẠM TÍNH".into(), 11.0),
        (format!("Bill #{}", bill.row.bill_no), 10.0),
    ];
    for item in &bill.items {
        let clean: String = item
            .name
            .chars()
            .map(|ch| if ch.is_control() { ' ' } else { ch })
            .collect();
        let chars: Vec<char> = clean.chars().collect();
        for chunk in chars.chunks(29) {
            lines.push((chunk.iter().collect(), 9.0));
        }
        lines.push((
            format!(
                "{} × {} = {} đ",
                item.quantity, item.unit_price_vnd, item.line_total_vnd
            ),
            8.0,
        ));
    }
    lines.push((
        format!("Tạm tính: {} đ", bill.row.effective_total_vnd),
        10.0,
    ));
    lines
}

pub(super) fn render(bill: &Bill) -> Result<Vec<u8>, ApiError> {
    let lines = lines(bill);
    // Each page is receipt width; break long bills with the same margins.
    let mut chunks = lines.chunks(68);
    let first = chunks.next().expect("receipt header exists");
    let height = |chunk: &[(String, f32)]| (16.0 + chunk.len() as f32 * 4.6).max(45.0);
    let (doc, page, layer) = PdfDocument::new(
        "Kiot POS - Bill tam tinh",
        Mm(80.0),
        Mm(height(first)),
        "Bill",
    );
    let font = doc
        .add_external_font(File::open(FONT).map_err(|_| failure())?)
        .map_err(|_| failure())?;
    let draw = |page, layer, chunk: &[(String, f32)]| {
        let canvas = doc.get_page(page).get_layer(layer);
        for (index, (text, size)) in chunk.iter().enumerate() {
            canvas.use_text(
                text,
                *size,
                Mm(5.0),
                Mm(height(chunk) - 8.0 - index as f32 * 4.6),
                &font,
            );
        }
    };
    draw(page, layer, first);
    for chunk in chunks {
        let (page, layer) = doc.add_page(Mm(80.0), Mm(height(chunk)), "Bill");
        draw(page, layer, chunk);
    }
    let mut bytes = Vec::new();
    doc.save(&mut BufWriter::new(&mut bytes))
        .map_err(|_| failure())?;
    Ok(bytes)
}
