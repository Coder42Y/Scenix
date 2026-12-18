# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==1.4.4", "openpyxl==3.1.5"]
# ///

import json
import math
import shutil
import sys
import tempfile
from datetime import date, datetime, time
from pathlib import Path
from zipfile import BadZipFile

import duckdb

MAX_GROUPS = 100
DEFAULT_TOP = 20
MAX_FILTER_OPTIONS = 50
# 汇总方式：中文动词和 SQL 函数。
AGGREGATIONS = {"sum": ("求和", "sum"), "avg": ("求平均", "avg")}
# 带格式的数字文本：货币符号和空格，加标准千分位。空值标记不参与判断。
FORMAT_MARKS = "¥￥$€£\\s "
FORMATTED_NUMBER = r"[+-]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?"
NULL_TOKENS = ("", "n/a", "na", "null", "-", "--", "—")
# 时间粒度：中文名和标签的 strftime 格式。周按 ISO 周一对齐，标签是该周周一的日期。
GRANULARITIES = {
    "day": ("日", "%Y-%m-%d"),
    "week": ("周", "%Y-%m-%d"),
    "month": ("月", "%Y-%m"),
    "quarter": ("季度", None),
    "year": ("年", "%Y"),
}


class CsvInputError(ValueError):
    """An actionable validation error, separate from library or OS diagnostics."""

    def __init__(self, message, tool_message=None):
        super().__init__(message)
        self.tool_message = tool_message or message


def schema(connection):
    return connection.execute("DESCRIBE source").fetchall()


def profile(connection):
    row_count = connection.execute("SELECT count(*) FROM source").fetchone()[0]
    return {
        "rowCount": row_count,
        "columns": [{"name": column[0], "type": column[1]} for column in schema(connection)],
    }


def cell_text(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, datetime):
        return value.date().isoformat() if value.time() == time(0) else value.isoformat(sep=" ")
    if isinstance(value, date):
        return value.isoformat()
    return str(value)


def csv_line(cells):
    # 脚本自己叫 csv.py，标准库 csv 模块会被它遮住，所以手写。只在必要时加引号，保留 DuckDB 的类型推断。
    return ",".join(
        '"' + cell.replace('"', '""') + '"' if any(mark in cell for mark in ',"\r\n') else cell
        for cell in cells
    ) + "\n"


def workbook_to_csv(source, destination):
    """把 Excel 首个可见且有数据的工作表写成 CSV，类型交给 DuckDB 推断。返回工作表名。"""
    from openpyxl import load_workbook

    workbook = load_workbook(source, read_only=True, data_only=True)
    try:
        for sheet in workbook.worksheets:
            if sheet.sheet_state != "visible":
                continue
            rows = (row for row in sheet.iter_rows(values_only=True) if any(cell is not None for cell in row))
            header = next(rows, None)
            first = next(rows, None)
            if header is None or first is None:
                continue
            width = max(index for index, cell in enumerate(header, 1) if cell is not None)
            names = [str(cell).strip() if cell is not None and str(cell).strip() else f"列{index}"
                     for index, cell in enumerate(header[:width], 1)]
            with open(destination, "w", newline="", encoding="utf-8") as output:
                output.write(csv_line(names))
                output.write(csv_line([cell_text(cell) for cell in (list(first) + [None] * width)[:width]]))
                for row in rows:
                    output.write(csv_line([cell_text(cell) for cell in (list(row) + [None] * width)[:width]]))
            return sheet.title
    finally:
        workbook.close()
    raise CsvInputError("Excel 文件里没有可读取的数据。")


def clean_numeric_columns(connection):
    """把「¥1,234.50」这类带格式的数字文本列转成 DOUBLE，返回被转换的列名。

    只有所有非空值都是带货币符号、空格或标准千分位的数字时才整列转换，有一个对不上就不动，
    避免悄悄丢数据。「1.234,56」这类写法不匹配，保持文本。没有任何值带格式的列（如编号 007）也不动。
    """
    tokens = "(" + ", ".join(f"'{token}'" for token in NULL_TOKENS) + ")"
    cleaned = []
    for name, kind, *_ in schema(connection):
        if kind != "VARCHAR":
            continue
        column = '"' + name.replace('"', '""') + '"'
        stripped = rf"regexp_replace(trim({column}), '[{FORMAT_MARKS}]', '', 'g')"
        filled = f"{column} IS NOT NULL AND lower(trim({column})) NOT IN {tokens}"
        filled_count, parsed, formatted = connection.execute(f"""
            SELECT count(*) FILTER (WHERE {filled}),
                   count(*) FILTER (WHERE {filled} AND regexp_full_match({stripped}, '{FORMATTED_NUMBER}')),
                   count(*) FILTER (WHERE {filled} AND regexp_matches({column}, '[{FORMAT_MARKS},]'))
            FROM source
        """).fetchone()
        if filled_count == 0 or parsed != filled_count or formatted == 0:
            continue
        connection.execute(f"""
            ALTER TABLE source ALTER COLUMN {column} SET DATA TYPE DOUBLE USING (
                CASE WHEN {filled} THEN CAST(replace({stripped}, ',', '') AS DOUBLE) END
            )
        """)
        cleaned.append(name)
    return cleaned


def import_csv(database, source, query, selected):
    # A fixed staging filename keeps CSV glob syntax from expanding a user's filename.
    with tempfile.TemporaryDirectory(dir=Path(database).parent) as folder:
        staging = Path(folder) / "input.csv"
        sheet = None
        if Path(source).suffix.lower() == ".xlsx":
            try:
                sheet = workbook_to_csv(source, staging)
            except BadZipFile:
                raise CsvInputError("无法读取此 Excel 文件。请用表格软件另存为有效的 .xlsx 文件。") from None
        else:
            shutil.copyfile(source, staging)
        with duckdb.connect(database, config={"autoload_known_extensions": False}) as connection:
            connection.execute("CREATE TABLE source AS SELECT * FROM read_csv(?, header=true)", [str(staging)])
            cleaned = clean_numeric_columns(connection)
            shape = profile(connection)
            if sheet is not None:
                shape["sheet"] = sheet
            if cleaned:
                shape["cleaned"] = cleaned
            projection = aggregate(connection, query, selected, True) if query is not None else None
            return {"profile": shape, "projection": projection}


def identifier(columns, name):
    if name not in columns:
        raise CsvInputError(f"CSV 没有列 {name!r}。", "CSV 没有指定的列。请查看数据结构后重试。")
    return '"' + name.replace('"', '""') + '"'


def bucket_label(granularity, bucket):
    if granularity == "quarter":
        return f"strftime({bucket}, '%Y') || '-Q' || CAST(quarter({bucket}) AS VARCHAR)"
    return f"strftime({bucket}, '{GRANULARITIES[granularity][1]}')"


def aggregate(connection, query, selected, include_options):
    columns = {name: kind for name, kind, *_ in schema(connection)}
    dimension = identifier(columns, query["dimension"])
    group, label = dimension, f"CAST({dimension} AS VARCHAR)"
    granularity = query.get("granularity")
    if granularity is not None:
        if granularity not in GRANULARITIES:
            raise CsvInputError("不支持的时间粒度。")
        if not columns[query["dimension"]].startswith(("DATE", "TIMESTAMP")):
            raise CsvInputError(f"指定的分组列不是日期列，无法按{GRANULARITIES[granularity][0]}汇总。")
        group = f"date_trunc('{granularity}', {dimension})"
        label = bucket_label(granularity, group)
    metric = query.get("metric")
    aggregation = query.get("aggregation")
    if aggregation is not None and aggregation not in AGGREGATIONS:
        raise CsvInputError("不支持的汇总方式。")
    if aggregation is not None and metric is None:
        raise CsvInputError(f"{AGGREGATIONS[aggregation][0]}需要指定数值列。")
    expression = "count(*)"
    conditions = [f"{dimension} IS NOT NULL"]
    if metric is not None:
        column = identifier(columns, metric)
        verb, function = AGGREGATIONS[aggregation or "sum"]
        if not columns[metric].startswith((
            "TINYINT", "SMALLINT", "INTEGER", "BIGINT", "HUGEINT",
            "UTINYINT", "USMALLINT", "UINTEGER", "UBIGINT", "UHUGEINT",
            "FLOAT", "DOUBLE", "DECIMAL",
        )):
            raise CsvInputError(
                f"指定的汇总列需要是数值才能{verb}。该列含有无法识别为数字的内容，"
                "请如实告诉用户这一列无法计算，不要换成其他列或改成计数。"
            )
        expression = f"{function}({column})"
        conditions.append(f"{column} IS NOT NULL")
    params = []
    options = []
    if "filterColumn" in query:
        if query["filterColumn"] == query["dimension"]:
            raise CsvInputError("筛选列不能和分组列相同，请换一列或不加筛选。")
        filter_column = identifier(columns, query["filterColumn"])
        if include_options:
            options = [item[0] for item in connection.execute(f"""
                SELECT DISTINCT CAST({filter_column} AS VARCHAR) AS label FROM source
                WHERE {filter_column} IS NOT NULL ORDER BY label LIMIT {MAX_FILTER_OPTIONS + 1}
            """).fetchall()]
            if len(options) > MAX_FILTER_OPTIONS:
                raise CsvInputError(f"筛选列的取值超过 {MAX_FILTER_OPTIONS} 个，请换一列或不加筛选。")
            if selected not in options:
                selected = None
        if selected is not None:
            conditions.append(f"CAST({filter_column} AS VARCHAR) = ?")
            params.append(selected)
    where = " AND ".join(conditions)
    by_value = query.get("sort") == "value"
    raw_limit = query.get("limit")
    if raw_limit is None:
        limit = DEFAULT_TOP if by_value else MAX_GROUPS
    else:
        limit = int(raw_limit)
        if limit < 1:
            raise CsvInputError("显示个数至少为 1。")
    order = "value DESC, label" if by_value else group
    total = connection.execute(f"""
        SELECT count(*) FROM (SELECT 1 FROM source WHERE {where} GROUP BY {group})
    """, params).fetchone()[0]
    values = connection.execute(f"""
        SELECT {label} AS label, {expression} AS value
        FROM source WHERE {where}
        GROUP BY {group} ORDER BY {order} LIMIT {min(limit, MAX_GROUPS)}
    """, params).fetchall()
    rows = []
    for label, value in values:
        if value is not None and math.isfinite(value):
            rows.append({"label": label, "value": float(value)})
    return {"rows": rows, "options": options, "selection": selected, "total": total}


def main():
    request = json.load(sys.stdin)
    if request["operation"] == "import":
        response = import_csv(
            request["database"], request["source"], request.get("query"), request.get("selected"),
        )
    elif request["operation"] in {"aggregate", "sample"}:
        with duckdb.connect(request["database"], read_only=True, config={"enable_external_access": False}) as connection:
            if request["operation"] == "sample":
                names = [column[0] for column in schema(connection)[:12]]
                select_list = ", ".join(
                    f"substr(CAST({identifier(names, name)} AS VARCHAR), 1, 120)" for name in names
                )
                response = [dict(zip(names, row)) for row in connection.execute(
                    f"SELECT {select_list} FROM source LIMIT 3"
                ).fetchall()]
            else:
                response = aggregate(connection, request["query"], request["selected"], request["includeOptions"])
    else:
        raise ValueError("未知的 CSV 操作。")
    print(json.dumps(response, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    # Node writes and reads UTF-8 JSON, regardless of the Windows ANSI code page.
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        main()
    except CsvInputError as error:
        print(json.dumps({"inputError": str(error), "toolMessage": error.tool_message}, ensure_ascii=False))
        sys.exit(2)
