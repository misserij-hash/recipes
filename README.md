# Recipe Index

Personal, phone-first recipe book and kitchen reference — hosted free on GitHub Pages and installable as an offline-capable home screen app (PWA).

**Live URL:** https://misserij-hash.github.io/recipes/

## Add to Your Phone Home Screen

* **iPhone (Safari):** Open the site in Safari → tap the **Share** button → **Add to Home Screen** → **Add**.
* **Android (Chrome):** Open the site in Chrome → tap the menu (`⋮`) → **Add to Home screen** / **Install app**.

Once added, it opens full-screen without a browser bar and caches all recipes offline for grocery shopping and cooking.

## Adding or Editing a Recipe

Every recipe lives as a plain Markdown file inside [`recipes/`](recipes/). You can add or edit any file right from GitHub (including the GitHub mobile app) — pushing to `main` automatically rebuilds `data/recipes.json` and republishes the site in ~30 seconds.

### Template (`recipes/my-new-dish.md`)

```markdown
---
title: My New Dish
category: Pasta & Risotto
time: 25
serves: 2-4
tags: [Pasta, Quick]
key_ingredients: [pasta, garlic, olive oil, lemon]
equipment: 1 pot, 1 skillet
wine: Vermentino or Pinot Grigio
wine_note: Crisp Italian white that brightens garlic and lemon.
image: images/my-new-dish.jpg
source_label: NYT Cooking
source_url: https://cooking.nytimes.com/...
---

## Ingredients
- 1 lb pasta
- 4 cloves garlic, sliced
- 2 tablespoons olive oil

## Instructions

### Prep
1. Boil generously salted water.

### Finish
1. Toss pasta with garlic oil and lemon zest.

## Notes
- Extra chili flakes make it even better.
```

* `image`, `equipment`, `serves`, `source_label`, `source_url`, `key_ingredients`, and `## Notes` are all optional.
* If you add a photo to `images/`, keep it around 1000px wide for fast loading.

## Running Locally

```bash
python3 scripts/build_recipes.py
python3 -m http.server 8000
```
