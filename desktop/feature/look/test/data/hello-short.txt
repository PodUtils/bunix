from datetime import date, timedelta

DAYS = {"salad": 45, "tomato": 90}

for plant, days in DAYS.items():
    day = date.today() + timedelta(days)
    print(plant, "is ready on", day)
print("Happy gardening!")
