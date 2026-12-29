#!/usr/bin/env python3
"""
Compiles Markdown recipe files in recipes/*.md into data/recipes.json.
Zero external dependencies (Python 3 stdlib only).
"""

import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RECIPES_DIR = ROOT / "recipes"
OUT_FILE = ROOT / "data" / "recipes.json"

CATEGORY_ORDER = [
    "Pasta & Risotto",
    "Mains, Burgers & Seafood",
    "Curries, Stir-Fry & Bowls",
    "Sides & Snacks",
    "Baking & Sweets",
]


def parse_frontmatter(text: str):
    """Parse simple YAML-like frontmatter delimited by --- lines."""
    meta = {}
    body = text
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", text, re.S)
    if not m:
        return meta, body

    fm_text, body = m.group(1), m.group(2)
    for raw_line in fm_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or ":" not in line:
            continue
        key, val = line.split(":", 1)
        key = key.strip()
        val = val.strip()
        if val.startswith("[") and val.endswith("]"):
            inner = val[1:-1].strip()
            if not inner:
                meta[key] = []
            else:
                meta[key] = [
                    item.strip().strip('"').strip("'")
                    for item in inner.split(",")
                    if item.strip()
                ]
        else:
            meta[key] = val.strip('"').strip("'")
    return meta, body


def derive_key_ingredients(ingredients):
    """Fallback key ingredient preview if key_ingredients isn't set in frontmatter."""
    cleaned = []
    unit_re = re.compile(
        r"^(?:[\d¼½¾⅓⅔⅛./\-\s]+)?(?:lb|lbs|oz|cups?|tbsp|tsp|tablespoons?|teaspoons?|cloves?|cans?|ears?|jars?|sprigs?|slices?|packets?|fillets?|heads?|bunches?|small|medium|large|thumb|pinch|dash|stick|bag)\b\.?\s*(?:of\s+)?",
        re.I,
    )
    for item in ingredients[:6]:
        s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", item)
        s = re.sub(r"[\(\{\[].*?[\)\}\]]", "", s).strip()
        s = unit_re.sub("", s).strip(" ,;-")
        s = s.split(",")[0].split(";")[0].strip()
        if s and s.lower() not in ("salt and pepper", "olive oil", "salt", "pepper"):
            cleaned.append(s)
    return cleaned[:5]


def parse_recipe_markdown(path: Path):
    text = path.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(text)
    slug = path.stem

    ingredients = []
    sections = []
    notes = []

    current_h2 = None
    current_sub = None

    for raw_line in body.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        if line.startswith("## "):
            heading = line[3:].strip().lower()
            if "ingredient" in heading:
                current_h2 = "ingredients"
            elif "instruction" in heading or "step" in heading or "direction" in heading or "method" in heading:
                current_h2 = "instructions"
            elif "note" in heading:
                current_h2 = "notes"
            else:
                current_h2 = heading
            current_sub = None
            continue

        if line.startswith("### ") and current_h2 == "instructions":
            current_sub = {"heading": line[4:].strip(), "steps": []}
            sections.append(current_sub)
            continue

        if current_h2 == "ingredients":
            m = re.match(r"^[-*•]\s+(.*)$", line)
            if m:
                ingredients.append(m.group(1).strip())
            else:
                ingredients.append(line)
        elif current_h2 == "instructions":
            m = re.match(r"^(?:\d+[.)]\s+|[-*•]\s+)(.*)$", line)
            step_text = m.group(1).strip() if m else line
            if current_sub is None:
                current_sub = {"heading": "", "steps": []}
                sections.append(current_sub)
            current_sub["steps"].append(step_text)
        elif current_h2 == "notes":
            m = re.match(r"^[-*•]\s+(.*)$", line)
            notes.append(m.group(1).strip() if m else line)

    image = meta.get("image", "")
    if image and not (ROOT / image).exists():
        image = ""

    alt_image = meta.get("alt_image", "")
    if alt_image and not (ROOT / alt_image).exists():
        alt_image = ""
    if not alt_image:
        for ext in (".jpg", ".jpeg", ".webp", ".png"):
            candidate = f"images/alt/{slug}{ext}"
            if (ROOT / candidate).exists():
                alt_image = candidate
                break

    tags = meta.get("tags", [])
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",") if t.strip()]

    key_ingredients = meta.get("key_ingredients", [])
    if isinstance(key_ingredients, str):
        key_ingredients = [k.strip() for k in key_ingredients.split(",") if k.strip()]
    if not key_ingredients:
        key_ingredients = derive_key_ingredients(ingredients)

    order_val = meta.get("order", "")
    try:
        order_num = int(order_val)
    except (ValueError, TypeError):
        order_num = 999

    time_raw = meta.get("time", "")
    time_minutes = None
    time_label = ""
    if time_raw:
        m_t = re.search(r"(\d+)", str(time_raw))
        if m_t:
            time_minutes = int(m_t.group(1))
            if time_minutes >= 60:
                hrs, mins = divmod(time_minutes, 60)
                time_label = f"{hrs}h {mins}m" if mins else f"{hrs}h"
            else:
                time_label = f"{time_minutes}m"

    return {
        "slug": slug,
        "order": order_num,
        "title": meta.get("title", slug.replace("-", " ").title()),
        "category": meta.get("category", "Uncategorized"),
        "timeMinutes": time_minutes,
        "timeLabel": time_label,
        "serves": meta.get("serves", ""),
        "tags": tags,
        "keyIngredients": key_ingredients,
        "equipment": meta.get("equipment", ""),
        "wine": meta.get("wine", ""),
        "wineNote": meta.get("wine_note", ""),
        "image": image,
        "altImage": alt_image,
        "sourceLabel": meta.get("source_label", ""),
        "sourceUrl": meta.get("source_url", ""),
        "ingredients": ingredients,
        "sections": sections,
        "notes": notes,
    }


def main():
    RECIPES_DIR.mkdir(parents=True, exist_ok=True)
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)

    md_files = sorted(RECIPES_DIR.glob("*.md"))
    recipes = [parse_recipe_markdown(p) for p in md_files]

    cat_rank = {c: i for i, c in enumerate(CATEGORY_ORDER)}
    recipes.sort(key=lambda r: (cat_rank.get(r["category"], 99), r["order"], r["title"].lower()))

    # Collect unique categories in display order
    categories = []
    for r in recipes:
        if r["category"] not in categories:
            categories.append(r["category"])

    payload = {
        "generatedBy": "scripts/build_recipes.py",
        "count": len(recipes),
        "categories": categories,
        "recipes": recipes,
    }

    OUT_FILE.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Built {OUT_FILE.relative_to(ROOT)} with {len(recipes)} recipes across {len(categories)} categories.")


if __name__ == "__main__":
    main()
