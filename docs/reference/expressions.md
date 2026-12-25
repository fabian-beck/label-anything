# Expression language

An expression computes a value for each item from its data. Three
[priority](../tutorials/priority.md) options take one: `priority.tiers[].where`,
`priority.terms[].expr` and `priority.coverage.by`.

| Expression | Use |
|---|---|
| `attrs.capital == true` | a tier for capitals |
| <code>attrs.pop &gt; 100000 &#124;&#124; attrs.capital</code> | a tier with two conditions |
| `attrs.category in ["core", "api"]` | a tier for some categories |
| `log(attrs.loc) * attrs.cbo` | a priority term from two attributes |
| `coalesce(attrs.rank, 99)` | a priority term with a value for items without a rank |
| `attrs.region` | a coverage group |

## Variables

| Name | Value |
|---|---|
| `attrs` | the item's `attrs`: `attrs.name` or `attrs["name"]` reads one |
| `id`, `index` | the item's id, and its position in `items`, from 0 |
| `text` | the label's text |
| `priority`, `tier` | as the item sets them, else `null` |
| `x`, `y` | the anchor in canvas pixels |

## Operators

From the loosest to the tightest:

| Operator | Meaning |
|---|---|
| <code>&#124;&#124;</code> | or |
| `&&` | and |
| `!` | not. It applies to a whole comparison: `!a == b` is `!(a == b)`. |
| `==`, `!=` | equal, not equal |
| `<`, `<=`, `>`, `>=` | for two numbers or two strings, else `false` |
| `in`, `not in` | in a list: `attrs.kind in ["a", "b"]` |
| `+`, `-` | for numbers; `+` also joins strings |
| `*`, `/`, `%` | for numbers |

## Functions

| Function | Value |
|---|---|
| `abs(n)`, `floor(n)`, `ceil(n)`, `round(n)`, `sqrt(n)` | as usual |
| `log(n)`, `log1p(n)` | the natural logarithm of n, and of 1 + n |
| `min(a, …)`, `max(a, …)` | the smallest or largest number |
| `len(v)` | the length of a string or list |
| `lower(s)`, `upper(s)` | for the letters A–Z |
| `number(v)` | a string or boolean as a number |
| `startsWith(s, t)`, `endsWith(s, t)`, `contains(s, t)` | tests of strings; `contains` also looks in a list |
| `coalesce(a, …)` | the first argument that is not `null` |

`text.startsWith("X")` is another way to write `startsWith(text, "X")`; this works for every
function.

## Missing values

Evaluation never fails. A missing attribute, a division by zero, or arithmetic with anything
but numbers gives `null`. As a condition, `null`, `false`, `0`, `""` and an empty list are
false. In a priority term, a boolean counts as 1 or 0. Anything else that is not a number is
missing and counts 0, the lowest value of a normalized term.

The [full grammar and semantics](gh:spec/expr.peg) are on GitHub.
