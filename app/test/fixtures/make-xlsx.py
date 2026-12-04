# /// script
# requires-python = ">=3.11"
# dependencies = ["openpyxl==3.1.5"]
# ///
"""生成 sales.xlsx：首个工作表有数据，第二个工作表应被忽略。用法：uv run --script make-xlsx.py"""
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook

workbook = Workbook()
sheet = workbook.active
sheet.title = "销量"
sheet.append(["日期", "地区", "金额", "已付款"])
sheet.append([datetime(2024, 1, 3), "华东", 100, True])
sheet.append([datetime(2024, 1, 20), "华北", 250.5, False])
sheet.append([datetime(2024, 2, 10), "华东", 80, True])
sheet.append([datetime(2024, 2, 11), "华南", None, True])
notes = workbook.create_sheet("备注")
notes.append(["不应出现在数据里"])
workbook.save(Path(__file__).with_name("sales.xlsx"))
