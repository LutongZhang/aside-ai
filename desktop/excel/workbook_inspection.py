"""Read and calculate the bound, already-open Excel workbook with xlwings."""
import datetime
import json
import re
import sys
from pathlib import Path

import xlwings as xw


def workbook(path):
    expected = Path(path).resolve()
    matches = [
        book for app in xw.apps for book in app.books
        if Path(book.fullname).resolve() == expected
    ]
    if len(matches) != 1:
        raise RuntimeError("请打开绑定的 Excel 工作簿；无法唯一定位该工作簿")
    return matches[0]


def matrix(value, rows, columns):
    if isinstance(value, (list, tuple)) and value and isinstance(value[0], (list, tuple)):
        return [list(row) for row in value]
    if rows == columns == 1:
        return [[value]]
    if rows == 1:
        return [list(value)]
    if columns == 1:
        return [[item] for item in value]
    return [list(row) for row in value]


def axes(chart):
    result = []
    if chart.chart_type.startswith(("pie", "doughnut")):
        return result
    kinds = ["category", "value"]
    if any(series.axis_group == "secondary" for series in chart.series):
        kinds.extend(["secondary_category", "secondary_value"])
    for kind in kinds:
        axis = getattr(chart, f"{kind}_axis")
        visible = bool(axis.visible)
        result.append({
            "type": kind.removeprefix("secondary_"), "group": "secondary" if kind.startswith("secondary_") else "primary", "exists": visible,
            "title": axis.title if visible else "",
        })
    return result


def inspect(book):
    # Excel for Mac calculates ranges natively. Do not calculate other open books.
    for sheet in book.sheets:
        sheet.used_range.api.calculate(timeout=30)
    sheets = []
    for sheet in book.sheets:
        area = sheet.used_range
        rows, columns = area.rows.count, area.columns.count
        values = area.options(ndim=2).value
        # xlwings 0.37.17's Mac err_to_str converter fails for a multi-cell range.
        # Read Excel's displayed errors separately, keeping numeric values native.
        displayed = matrix(area.api.string_value.get(timeout=30), rows, columns)
        for r, row in enumerate(displayed):
            for c, text in enumerate(row):
                if isinstance(text, str) and re.fullmatch(
                    r"#(?:REF!|DIV/0!|VALUE!|N/A|NAME\?|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA|BUSY!|CONNECT!|BLOCKED!|UNKNOWN!|FIELD!)",
                    text,
                ):
                    values[r][c] = text
        charts = [{
            "name": chart.name, "type": chart.chart_type, "title": chart.title,
            "left": chart.left, "top": chart.top, "width": chart.width, "height": chart.height,
            "series": [{
                "name": series.name, "formula": series.api.formula.get(),
                "x": series.api.xvalues.get(), "y": series.api.series_values.get(),
            } for series in chart.series],
            "axes": axes(chart),
        } for chart in sheet.charts]
        sheets.append({
            "name": sheet.name, "range": area.address,
            "values": values,
            "formulas": matrix(area.formula2, rows, columns),
            "charts": charts,
        })
    book.save()
    return {"path": book.fullname, "saved": bool(book.api.saved.get()), "sheets": sheets}


def json_value(value):
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    return str(value)


if __name__ == "__main__":
    print(json.dumps(inspect(workbook(sys.argv[1])), ensure_ascii=False, default=json_value, allow_nan=False))
