# /// script
# requires-python = ">=3.11"
# dependencies = ["openpyxl==3.1.5"]
# ///
"""从公开 CSV 派生 Excel 基准数据集：真实日期单元格、中文工作表名、首个工作表之外还有一个应被忽略的工作表。"""
import csv
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook

data = Path(__file__).parent / "datasets"

with open(data / "seattle-weather.csv", encoding="utf-8") as source:
    rows = list(csv.DictReader(source))

workbook = Workbook()
sheet = workbook.active
sheet.title = "气象记录"
sheet.append(["日期", "降水量", "最高温", "最低温", "风速", "天气"])
for row in rows:
    sheet.append([
        datetime.strptime(row["date"], "%Y-%m-%d"),
        float(row["precipitation"]), float(row["temp_max"]), float(row["temp_min"]), float(row["wind"]),
        row["weather"],
    ])
workbook.create_sheet("说明").append(["数据来自 vega-datasets seattle-weather"])
workbook.save(data / "气象.xlsx")
