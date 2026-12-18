"""从公开英文数据集派生中文表头、含脏数据的基准数据集。固定随机种子，可重复生成。"""
import csv
import random
from pathlib import Path

data = Path(__file__).parent / 'datasets'
random.seed(7)

# tips -> 餐厅账单：中文表头与取值，5% 空小费，3% 金额带货币符号（混合类型）
head = {'total_bill': '账单金额', 'tip': '小费', 'sex': '性别', 'smoker': '是否吸烟', 'day': '星期', 'time': '餐段', 'size': '人数'}
vals = {'Female': '女', 'Male': '男', 'Yes': '是', 'No': '否', 'Sun': '周日', 'Sat': '周六', 'Thur': '周四', 'Fri': '周五', 'Dinner': '晚餐', 'Lunch': '午餐'}
with open(data / 'tips.csv', encoding='utf-8') as f:
    rows = list(csv.DictReader(f))
with open(data / '餐厅账单.csv', 'w', newline='', encoding='utf-8') as f:
    w = csv.writer(f)
    w.writerow(head.values())
    for r in rows:
        row = [vals.get(r[k], r[k]) for k in head]
        if random.random() < 0.05:
            row[1] = ''
        if random.random() < 0.03:
            row[0] = '¥' + row[0]
        w.writerow(row)

# penguins -> 企鹅测量：中文表头，保留原有缺失值
head = {'species': '物种', 'island': '岛屿', 'bill_length_mm': '喙长_毫米', 'bill_depth_mm': '喙深_毫米', 'flipper_length_mm': '鳍长_毫米', 'body_mass_g': '体重_克', 'sex': '性别'}
with open(data / 'penguins.csv', encoding='utf-8') as f:
    rows = list(csv.DictReader(f))
with open(data / '企鹅测量.csv', 'w', newline='', encoding='utf-8') as f:
    w = csv.writer(f)
    w.writerow(head.values())
    for r in rows:
        w.writerow([r[k] for k in head])
