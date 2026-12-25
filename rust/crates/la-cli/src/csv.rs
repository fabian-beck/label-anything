//! Minimal CSV reader for `place --anchors` (RFC 4180 quoting).

use serde_json::{json, Value};
use std::collections::HashMap;

pub struct CsvOpts {
    pub x_col: String,
    pub y_col: String,
    pub labels_col: String,
    pub id_col: Option<String>,
    pub priority_col: Option<String>,
}

/// Parse CSV text into rows of fields, each with the line number it starts on (1-based).
/// The separator is a comma, or the semicolon or tab of a header line without one. A leading
/// UTF-8 byte order mark is skipped; blank lines are not rows.
///
/// A quoted field that is not closed is an error: it would take rows with it, up to the next
/// quote in the file.
fn parse(text: &str) -> Result<Vec<(usize, Vec<String>)>, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let header = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let separator = [',', ';', '\t'].into_iter().find(|&c| header.contains(c));
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    // the line where the open quoted field starts
    let mut quoted = None;
    let (mut line, mut start) = (1, 1);
    let mut chars = text.chars().peekable();
    let unclosed = |line| {
        format!("row {line}: a quoted field is not closed, or text follows the closing quote")
    };
    while let Some(c) = chars.next() {
        if c == '\n' {
            line += 1;
        }
        if let Some(opened) = quoted {
            if c != '"' {
                field.push(c);
                continue;
            }
            match chars.peek() {
                Some('"') => {
                    field.push('"');
                    chars.next();
                }
                Some(&n) if !n.is_whitespace() && Some(n) != separator => {
                    return Err(unclosed(opened));
                }
                _ => quoted = None,
            }
            continue;
        }
        match c {
            '"' if field.trim().is_empty() => {
                field.clear();
                quoted = Some(line);
            }
            c if Some(c) == separator => row.push(std::mem::take(&mut field)),
            '\r' => {}
            '\n' => {
                row.push(std::mem::take(&mut field));
                if !(row.len() == 1 && row[0].trim().is_empty()) {
                    rows.push((start, std::mem::take(&mut row)));
                } else {
                    row.clear();
                }
                start = line;
            }
            c => field.push(c),
        }
    }
    if let Some(opened) = quoted {
        return Err(unclosed(opened));
    }
    if !field.trim().is_empty() || !row.is_empty() {
        row.push(field);
        rows.push((start, row));
    }
    Ok(rows)
}

/// Build a problem from the text of a CSV of anchors (`name` names it in messages). Other
/// columns become `attrs` (numbers where they parse as finite numbers, else strings). Rows
/// with an empty label are not labeled: their points become the obstacle class `points`.
/// Errors name the CSV row and column.
///
/// A row has no more fields than the header, but for empty ones at the end: a separator in a
/// label without quotes would otherwise cut the label and move what follows by a column.
/// Fields that a row lacks at its end are empty: where the last columns are empty in a block
/// of 16 rows, Excel leaves them out.
pub fn problem_from_csv(text: &str, name: &str, o: &CsvOpts) -> Result<Value, String> {
    let rows = parse(text).map_err(|e| format!("{name}: {e}"))?;
    let Some(((_, header), data)) = rows.split_first() else {
        return Err(format!("{name}: empty CSV"));
    };
    let used = |row: &[String]| {
        let last = row.iter().rposition(|f| !f.trim().is_empty());
        last.map_or(0, |i| i + 1)
    };
    let columns = used(header);
    let col = |c: &str, flag: &str| {
        header.iter().position(|h| h.trim() == c).ok_or_else(|| {
            let names: Vec<&str> = header.iter().map(|h| h.trim()).collect();
            format!(
                "{name}: no column '{c}' (columns: {}); choose one with {flag}",
                names.join(", ")
            )
        })
    };
    let xi = col(&o.x_col, "--x-col")?;
    let yi = col(&o.y_col, "--y-col")?;
    let li = col(&o.labels_col, "--labels-col")?;
    let idi = o
        .id_col
        .as_deref()
        .map(|c| col(c, "--id-col"))
        .transpose()?;
    let pi = o
        .priority_col
        .as_deref()
        .map(|c| col(c, "--priority-col"))
        .transpose()?;
    let finite = |s: &str| s.parse::<f64>().ok().filter(|v| v.is_finite());
    let mut items = Vec::new();
    let mut unlabeled = Vec::new();
    let mut ids: HashMap<&str, usize> = HashMap::new();
    for (r, (line, row)) in data.iter().enumerate() {
        let fields = used(row);
        if fields > columns {
            return Err(format!(
                "{name}: row {line}: {fields} instead of {columns} fields (a field that \
                 contains the separator needs quotes)"
            ));
        }
        let get = |i: usize| row.get(i).map(|s| s.trim()).unwrap_or("");
        let bad = |i: usize, what: String| {
            format!("{name}: row {line}, column '{}': {what}", header[i].trim())
        };
        let number = |i: usize| {
            finite(get(i)).ok_or_else(|| bad(i, format!("'{}' is not a finite number", get(i))))
        };
        let (x, y) = (number(xi)?, number(yi)?);
        if get(li).is_empty() {
            unlabeled.push(json!([x, y]));
            continue;
        }
        let mut attrs = serde_json::Map::new();
        for (k, h) in header.iter().enumerate() {
            if k == xi || k == yi || k == li {
                continue;
            }
            let v = get(k);
            if let Some(n) = finite(v) {
                attrs.insert(h.trim().to_string(), json!(n));
            } else if !v.is_empty() {
                attrs.insert(h.trim().to_string(), json!(v));
            }
        }
        let id = match idi {
            None => r.to_string(),
            Some(i) => {
                let id = get(i);
                if id.is_empty() {
                    return Err(bad(i, "a row with a label needs an id".into()));
                }
                if let Some(first) = ids.insert(id, *line) {
                    return Err(bad(i, format!("'{id}' is the id of row {first}, too")));
                }
                id.to_string()
            }
        };
        let mut item = json!({
            "id": id,
            "anchor": {"type": "point", "x": x, "y": y},
            "label": {"type": "text", "text": get(li)},
            "attrs": attrs,
        });
        // an empty priority cell leaves the item without an explicit priority
        if let Some(p) = pi.filter(|&p| !get(p).is_empty()) {
            item["priority"] = json!(number(p)?);
        }
        items.push(item);
    }
    let mut problem = json!({ "version": "1", "items": items });
    if !unlabeled.is_empty() {
        problem["obstacles"] = json!({"vector": [{"class": "points", "points": unlabeled}]});
    }
    Ok(problem)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts() -> CsvOpts {
        CsvOpts {
            x_col: "x".into(),
            y_col: "y".into(),
            labels_col: "label".into(),
            id_col: None,
            priority_col: Some("pop".into()),
        }
    }

    #[test]
    fn quoting() {
        let r = parse("a,b,c\n1,\"x, \"\"y\"\"\",3\n4, \"5\" ,6\" pipe\n").unwrap();
        assert_eq!(r[0], (1, vec!["a".into(), "b".into(), "c".into()]));
        assert_eq!(r[1], (2, vec!["1".into(), "x, \"y\"".into(), "3".into()]));
        assert_eq!(r[2], (3, vec!["4".into(), "5 ".into(), "6\" pipe".into()]));
    }

    #[test]
    fn byte_order_mark_and_line_numbers() {
        let r = parse("\u{feff}x,y\n  \n1,\"a\nb\"\n3,4").unwrap();
        assert_eq!(r[0].1, vec!["x", "y"]);
        assert_eq!((r[1].0, r[2].0), (3, 5));
    }

    #[test]
    fn semicolons_and_tabs() {
        for csv in ["x;y;label\n1;2;A, B\n", "x\ty\tlabel\n1\t2\tA, B\n"] {
            assert_eq!(parse(csv).unwrap()[1].1, vec!["1", "2", "A, B"]);
        }
        assert_eq!(parse("x,y;z\n").unwrap()[0].1, vec!["x", "y;z"]);
    }

    #[test]
    fn rows_and_columns_in_errors() {
        let bad = |csv: &str| problem_from_csv(csv, "t.csv", &opts()).unwrap_err();
        assert_eq!(
            bad("x,y,label,pop\n1,2,A,\n3,NaN,B,\n"),
            "t.csv: row 3, column 'y': 'NaN' is not a finite number"
        );
        assert_eq!(
            bad("x,y,label,pop\n1e400,2,A,1\n"),
            "t.csv: row 2, column 'x': '1e400' is not a finite number"
        );
        assert_eq!(
            bad("x,y,label,pop\n1,2,A,big\n"),
            "t.csv: row 2, column 'pop': 'big' is not a finite number"
        );
        assert_eq!(
            bad("name,x,y,pop\n"),
            "t.csv: no column 'label' (columns: name, x, y, pop); choose one with --labels-col"
        );
    }

    #[test]
    fn damaged_rows_are_errors() {
        let mut o = opts();
        o.priority_col = None;
        o.id_col = Some("id".into());
        let header = "id,x,y,label,\n";
        let build = |rows: &str| problem_from_csv(&format!("{header}{rows}"), "t.csv", &o);
        // empty fields at the end are fine, and may be missing
        let p = build("a,1,2,A\nb,1,2,B,\nc,1,2,C,,\nd,3,4\n").unwrap();
        assert_eq!(p["items"].as_array().unwrap().len(), 3);
        assert_eq!(p["obstacles"]["vector"][0]["points"], json!([[3.0, 4.0]]));
        let open = "a quoted field is not closed, or text follows the closing quote";
        for (rows, error) in [
            ("a,1,2,\"A\nb,1,2,B\n", format!("row 2: {open}")),
            (
                "a,1,2,A\nb,1,2,\"B\nc,1,2,\"C\"\n",
                format!("row 3: {open}"),
            ),
            (
                "a,1,2,Washington, D.C.\n",
                "row 2: 5 instead of 4 fields (a field that contains the separator needs quotes)"
                    .into(),
            ),
            (
                "a,1\n",
                "row 2, column 'y': '' is not a finite number".into(),
            ),
            (
                "a,1,2,A\n\na,3,4,B\n",
                "row 4, column 'id': 'a' is the id of row 2, too".into(),
            ),
            (
                "a,1,2,A\n ,3,4,B\n",
                "row 3, column 'id': a row with a label needs an id".into(),
            ),
        ] {
            assert_eq!(build(rows).unwrap_err(), format!("t.csv: {error}"));
        }
    }

    #[test]
    fn empty_labels_are_obstacles() {
        let p = problem_from_csv("x,y,label,pop\n1,2,A,\n3,4,,5\n5,6,C,inf\n", "t.csv", &{
            let mut o = opts();
            o.priority_col = None;
            o
        })
        .unwrap();
        assert_eq!(p["items"].as_array().unwrap().len(), 2);
        assert_eq!(p["items"][1]["id"], "2");
        assert_eq!(p["items"][1]["attrs"]["pop"], "inf");
        assert_eq!(p["obstacles"]["vector"][0]["points"], json!([[3.0, 4.0]]));
        let p = problem_from_csv("x,y,label,pop\n1,2,A,\n", "t.csv", &opts()).unwrap();
        assert!(p["items"][0].get("priority").is_none());
    }
}
