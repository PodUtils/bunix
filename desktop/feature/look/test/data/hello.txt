"""How long until the tomatoes are ripe?"""
from datetime import date, timedelta

PLANTS = {
    "salad": 45,
    "radish": 28,
    "tomato": 90,
}


def ripe(plant, sown):
    """The day when a plant is ready."""
    return sown + timedelta(days=PLANTS[plant])


today = date.today()
for plant in sorted(PLANTS):
    day = ripe(plant, today)
    print(f"{plant:8} {day:%d %B}  ({PLANTS[plant]} days)")
