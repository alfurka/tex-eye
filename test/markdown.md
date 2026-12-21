---
title: TeX Eye Markdown Sample
author: Ali Furkan Kalay
---

# Empirical Notes

This paragraph has *italic*, **bold**, ***bold italic***, ~~struck~~, and `inline code`, plus a link to [TeX Eye](https://github.com/alfurka/tex-eye) and a safe currency price of $5 to $10.

Inline math $\hat{\beta} = (X'X)^{-1}X'y$ sits naturally in prose, and display math renders centered:

$$
\sum_{i=1}^{n} (y_i - \hat{y}_i)^2 = \varepsilon'\varepsilon
$$

## Summary Table

| Group | Estimate | p-value |
|:------|:--------:|--------:|
| **Treated** | $0.12$ | 0.004 |
| Control | $0.03$ | 0.410 |

## Checklist & Code

- [ ] Review identification assumptions
- [x] Verify **KaTeX** rendering
- Nested note with `foo_bar_baz`

> Robustness checks leave the main point estimate unchanged.

```python
def ols(X, y):
    return (X.T @ X) ** -1 @ X.T @ y
```

---

![Pipeline diagram](markdown-fig.svg)
