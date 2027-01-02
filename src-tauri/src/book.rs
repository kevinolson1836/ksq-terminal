//! The checkout as an Excel file: the points, then everything that is known about the panel.

use rust_xlsxwriter::{Color, ConditionalFormatText, ConditionalFormatTextRule, DataValidation, ExcelDateTime, Format, FormatAlign, FormatBorder, Formula, Workbook, Worksheet, XlsxError};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Point {
    point: String,
    description: String,
    /// "Pass", "Fail" or "Not checked"
    result: String,
    value: String,
    units: String,
    status: String,
    priority: String,
    note: String,
    /// Local time like 2027-01-01T18:30:00, or empty
    at: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    address: String,
}

#[derive(Deserialize)]
pub struct Section {
    title: String,
    note: String,
    /// One cell is a heading, two are a label and its value, more are a table row.
    rows: Vec<Vec<String>>,
}

#[derive(Deserialize)]
pub struct Book {
    title: String,
    /// Shown over the points.
    facts: Vec<(String, String)>,
    points: Vec<Point>,
    info: Vec<Section>,
    /// Empty when no device list was read. The first row has the column names.
    devices: Vec<Vec<String>>,
}

const DARK: Color = Color::RGB(0x22_3A_3C);
const PALE: Color = Color::RGB(0xE6_F4_F2);

fn head() -> Format {
    Format::new().set_bold().set_font_color(Color::White).set_background_color(DARK).set_align(FormatAlign::VerticalCenter).set_text_wrap()
}
fn cell() -> Format {
    Format::new().set_border_bottom(FormatBorder::Thin).set_border_bottom_color(Color::RGB(0xD5_DA_DE)).set_align(FormatAlign::Top).set_text_wrap()
}

fn page(s: &mut Worksheet, title: &str, wide: bool) {
    if wide {
        s.set_landscape();
    }
    s.set_print_fit_to_pages(1, 0).set_margins(0.5, 0.5, 0.6, 0.6, 0.3, 0.3);
    s.set_footer(format!("&L{}&RPage &P of &N", title.replace('&', "&&")));
}

pub fn build(b: &Book) -> Result<Vec<u8>, XlsxError> {
    let big = Format::new().set_bold().set_font_size(16);
    let label = Format::new().set_font_color(Color::RGB(0x55_5B_66));
    let left = Format::new().set_align(FormatAlign::Left);
    let mut w = Workbook::new();

    // ---------------------------------------------------------------- points
    let s = w.add_worksheet().set_name("Checkout")?;
    page(s, &b.title, true);
    s.write_with_format(0, 0, &b.title, &big)?;
    let mut r = 1;
    for (k, v) in &b.facts {
        s.write_with_format(r, 0, k, &label)?;
        s.write_with_format(r, 1, v, &left)?;
        r += 1;
    }
    s.write_with_format(r, 0, "Checked by", &label)?;
    // Types and addresses only take up room when the panel has printed them.
    let known = b.points.iter().any(|p| !p.kind.is_empty() || !p.address.is_empty());
    let res: u16 = if known { 4 } else { 2 };
    let res_name = if known { 'E' } else { 'C' };
    let top = r + 2;
    let first = top + 1;
    let last = top + (b.points.len() as u32).max(1);
    // The counts stay right when a result is changed in Excel.
    for (i, (name, is)) in [("Points", ""), ("Pass", "Pass"), ("Fail", "Fail"), ("Not checked", "Not checked")].iter().enumerate() {
        let n = b.points.iter().filter(|p| is.is_empty() || p.result == *is).count();
        let f = if is.is_empty() { format!("=COUNTA(A{}:A{})", first + 1, last + 1) } else { format!("=COUNTIF({res_name}{}:{res_name}{},\"{is}\")", first + 1, last + 1) };
        s.write_with_format(1 + i as u32, 4, *name, &label)?;
        s.write_formula_with_format(1 + i as u32, 5, Formula::new(f).set_result(n.to_string()), &left)?;
    }
    let mut columns = vec![("Point", 38.0), ("Description", 26.0)];
    if known {
        columns.extend([("Type", 9.0), ("Address", 16.0)]);
    }
    columns.extend([("Result", 12.0), ("Value", 11.0), ("Units", 11.0), ("Status", 18.0), ("Priority", 9.0), ("Note", 40.0), ("Checked at", 17.0)]);
    for (c, (name, width)) in columns.iter().enumerate() {
        s.write_with_format(top, c as u16, *name, &head())?;
        s.set_column_width(c as u16, *width)?;
    }
    s.set_row_height(top, 20)?;
    let (text, time) = (cell(), cell().set_num_format("yyyy-mm-dd hh:mm").set_align(FormatAlign::Left));
    for (i, p) in b.points.iter().enumerate() {
        let r = first + i as u32;
        for (c, v) in [(0, &p.point), (1, &p.description), (res, &p.result), (res + 2, &p.units), (res + 3, &p.status), (res + 4, &p.priority), (res + 5, &p.note)] {
            s.write_with_format(r, c, v, &text)?;
        }
        if known {
            s.write_with_format(r, 2, &p.kind, &text)?;
            s.write_with_format(r, 3, &p.address, &text)?;
        }
        match p.value.parse::<f64>() {
            // Keeps as many decimals as the panel showed.
            Ok(n) if p.value.chars().all(|c| c.is_ascii_digit() || "-.".contains(c)) => {
                let places = p.value.split_once('.').map_or(0, |(_, d)| d.len());
                let f = if places == 0 { "0".to_string() } else { format!("0.{}", "0".repeat(places)) };
                s.write_with_format(r, res + 1, n, &cell().set_num_format(f).set_align(FormatAlign::Left))?;
            }
            _ => {
                s.write_with_format(r, res + 1, &p.value, &text)?;
            }
        }
        match ExcelDateTime::parse_from_str(&p.at) {
            Ok(t) => s.write_with_format(r, res + 6, &t, &time)?,
            Err(_) => s.write_with_format(r, res + 6, "", &text)?,
        };
    }
    for (is, ink, fill) in [("Pass", 0x00_61_00, 0xC6_EF_CE), ("Fail", 0x9C_00_06, 0xFF_C7_CE)] {
        let f = Format::new().set_font_color(Color::RGB(ink)).set_background_color(Color::RGB(fill));
        s.add_conditional_format(first, res, last, res, &ConditionalFormatText::new().set_rule(ConditionalFormatTextRule::BeginsWith(is.into())).set_format(f))?;
    }
    s.add_data_validation(first, res, last, res, &DataValidation::new().allow_list_strings(&["Pass", "Fail", "Not checked"])?)?;
    s.autofilter(top, 0, last, res + 6)?;
    s.set_freeze_panes(first, 1)?;
    s.set_repeat_rows(top, top)?;

    // ---------------------------------------------------------------- the panel
    let s = w.add_worksheet().set_name("Panel info")?;
    page(s, &b.title, false);
    s.set_column_width(0, 34)?.set_column_width(1, 44)?;
    for c in 2..6 {
        s.set_column_width(c, 16)?;
    }
    s.write_with_format(0, 0, &b.title, &big)?;
    let mut r = 2;
    if b.info.is_empty() {
        s.write_with_format(r, 0, "No panel reports were read.", &label)?;
    }
    let group = Format::new().set_bold().set_background_color(PALE);
    for sec in &b.info {
        for c in 0..6 {
            s.write_with_format(r, c, "", &head())?;
        }
        s.write_with_format(r, 0, &sec.title, &head().unset_text_wrap())?;
        s.write_with_format(r, 1, &sec.note, &head().unset_bold().unset_text_wrap())?;
        r += 1;
        for row in &sec.rows {
            if row.len() == 1 {
                // A long plain line may run over the empty cells to its right.
                s.write_with_format(r, 0, &row[0], &if row[0].len() < 40 { group.clone() } else { Format::new() })?;
            } else {
                for (c, v) in row.iter().enumerate() {
                    s.write_with_format(r, c as u16, v, &text)?;
                }
            }
            r += 1;
        }
        r += 1;
    }

    // ---------------------------------------------------------------- FLN devices
    if let Some((names, rows)) = b.devices.split_first() {
        let s = w.add_worksheet().set_name("FLN devices")?;
        page(s, &b.title, true);
        for (c, n) in names.iter().enumerate() {
            s.write_with_format(0, c as u16, n, &head())?;
            s.set_column_width(c as u16, if c == 0 { 42 } else if c == 1 { 30 } else { 17 })?;
        }
        for (i, row) in rows.iter().enumerate() {
            for (c, v) in row.iter().enumerate() {
                s.write_with_format(1 + i as u32, c as u16, v, &text)?;
            }
        }
        s.autofilter(0, 0, rows.len().max(1) as u32, names.len() as u16 - 1)?;
        s.set_freeze_panes(1, 1)?;
        s.set_repeat_rows(0, 0)?;
    }
    w.save_to_buffer()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_a_book_even_when_empty() {
        let b: Book = serde_json::from_value(serde_json::json!({ "title": "A & B", "facts": [], "points": [], "info": [], "devices": [] })).unwrap();
        assert!(build(&b).unwrap().starts_with(b"PK"));
        let b: Book = serde_json::from_value(serde_json::json!({
            "title": "A", "facts": [["Panel", "A"]], "devices": [["Name"], ["=1+1"]],
            "points": [{ "point": "=cmd", "description": "", "result": "Pass", "value": "-4.50", "units": "DEG F", "status": "Normal", "priority": "NONE", "note": "", "at": "2027-01-01T18:30:00" }],
            "info": [{ "title": "T", "note": "", "rows": [["Head"], ["IP Address", "10.0.2.2"], ["1", "2", "3"]] }]
        })).unwrap();
        assert!(build(&b).unwrap().starts_with(b"PK"));
    }
}
