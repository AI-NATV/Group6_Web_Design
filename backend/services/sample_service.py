"""A synthetic retail dataset, so a new user can try every page without a file.

The rows are simulated with a fixed random seed: growth, a weekly cycle, a
year-end peak and one declining category. They describe no real shop.
"""

from __future__ import annotations

import csv
import io
import math
import random
from datetime import date, timedelta
from functools import lru_cache

FILENAME = "demo_retail_sales.csv"
START, DAYS = date(2025, 1, 1), 546  # through 2026-06-30
CATEGORIES = {  # price, orders per day, change over the whole period
    "Electronics": (420, 7, 0.45), "Home": (95, 13, 0.20), "Fashion": (48, 20, -0.25), "Beauty": (27, 17, 0.60),
}
REGIONS = (("North", 0.38), ("Central", 0.22), ("South", 0.40))
WEEKDAY = (0.86, 0.84, 0.90, 0.97, 1.12, 1.30, 1.16)


@lru_cache(maxsize=1)
def sample_csv() -> bytes:
    rng = random.Random(20250101)
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(["date", "category", "region", "channel", "revenue", "quantity", "unit_price"])
    for offset in range(DAYS):
        day = START + timedelta(days=offset)
        progress = offset / (DAYS - 1)
        season = 1 + 0.35 * math.exp(-((day.timetuple().tm_yday - 345) / 18) ** 2)
        for name, (price, volume, growth) in CATEGORIES.items():
            region = rng.choices([item[0] for item in REGIONS], [item[1] for item in REGIONS])[0]
            channel = "Online" if rng.random() < 0.45 + 0.25 * progress else "Store"
            level = volume * (1 + growth * progress) * WEEKDAY[day.weekday()] * season
            quantity = max(1, round(level * rng.gauss(1, 0.12)))
            unit_price = round(price * rng.uniform(0.94, 1.06), 2)
            writer.writerow([day.isoformat(), name, region, channel, round(quantity * unit_price, 2), quantity, unit_price])
    return output.getvalue().encode()
