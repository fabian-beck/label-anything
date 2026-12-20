"""UMAP (McInnes, Healy & Melville 2018) in numpy and scipy, for the benchmark's embedding plots: a fixed seed gives
the same layout on every machine, without the numba stack of ``umap-learn``.

The steps are those of the reference implementation: the exact ``k`` nearest neighbours, each point's fuzzy
neighbourhood (``rho``: the distance to its nearest neighbour; ``sigma``: the bandwidth at which the memberships add
up to ``log2(k)``), their fuzzy union, a PCA start, the curve ``1 / (1 + a·d^(2b))`` fitted to ``min_dist`` and
``spread``, and stochastic gradient descent with negative sampling: every edge attracts its ends as often as its
weight says, each time with ``negative`` repulsions from random points, at a learning rate falling linearly to 0.
One step updates every edge due in an epoch at once (as GPU implementations do) instead of one after the other.
"""
from __future__ import annotations

import numpy as np
from scipy.optimize import curve_fit
from scipy.spatial import cKDTree


def _ab(min_dist: float, spread: float) -> tuple[float, float]:
    """``a`` and ``b`` of the low-dimensional membership ``1 / (1 + a·d^(2b))`` (as ``umap.umap_.find_ab_params``)."""
    x = np.linspace(0, spread * 3, 300)
    y = np.where(x < min_dist, 1.0, np.exp(-(x - min_dist) / spread))
    (a, b), _ = curve_fit(lambda d, a, b: 1.0 / (1.0 + a * d ** (2 * b)), x, y)
    return float(a), float(b)


def _memberships(d: np.ndarray, k: int) -> np.ndarray:
    """The fuzzy memberships of each point's ``k`` neighbours at distances ``d`` (n × k, nearest first)."""
    rho = d[:, 0]
    target = np.log2(k)
    lo, hi = np.zeros(len(d)), np.full(len(d), np.inf)
    sigma = np.ones(len(d))
    for _ in range(64):
        s = np.exp(-np.maximum(d - rho[:, None], 0.0) / sigma[:, None]).sum(axis=1)
        big = s > target
        hi = np.where(big, sigma, hi)
        lo = np.where(big, lo, sigma)
        sigma = np.where(np.isinf(hi), sigma * 2, (lo + hi) / 2)
    return np.exp(-np.maximum(d - rho[:, None], 0.0) / sigma[:, None])


def umap(x: np.ndarray, k: int = 15, min_dist: float = 0.1, spread: float = 1.0, epochs: int = 500,
         negative: int = 5, seed: int = 0) -> np.ndarray:
    """The 2-D UMAP layout of the rows of ``x`` (n × features)."""
    x = np.asarray(x, dtype=float)
    n = len(x)
    rng = np.random.default_rng(seed)
    d, nb = cKDTree(x).query(x, k + 1)
    d, nb = d[:, 1:], nb[:, 1:]  # without the point itself
    w = _memberships(d, k)
    # fuzzy union of the directed graph: w + wᵀ − w∘wᵀ
    edges: dict[tuple[int, int], float] = {}
    for i in range(n):
        for j, v in zip(nb[i], w[i]):
            a, b = (i, int(j)) if i < j else (int(j), i)
            u = edges.get((a, b))
            edges[(a, b)] = v if u is None else u + v - u * v
    keys = sorted(edges)
    head = np.array([a for a, _ in keys])
    tail = np.array([b for _, b in keys])
    weight = np.array([edges[q] for q in keys])
    keep = weight >= weight.max() / epochs  # as the reference: edges too weak to be sampled once are dropped
    head, tail, weight = head[keep], tail[keep], weight[keep]
    # PCA start, scaled to a box of 10
    xc = x - x.mean(axis=0)
    _u, _s, vt = np.linalg.svd(xc, full_matrices=False)
    vt = vt[:2] * np.sign(vt[:2, np.argmax(np.abs(vt[:2]), axis=1)].diagonal())[:, None]  # signs fixed, as svd_flip
    y = xc @ vt.T
    y = 10.0 * (y - y.min(axis=0)) / np.maximum(np.ptp(y, axis=0), 1e-12)
    y += rng.normal(0.0, 1e-4, y.shape)
    a, b = _ab(min_dist, spread)
    every = weight.max() / weight  # epochs per sample
    due = every.copy()
    for ep in range(epochs):
        alpha = 1.0 - ep / epochs
        on = due <= ep + 1
        if not on.any():
            continue
        due[on] += every[on]
        i, j = head[on], tail[on]
        diff = y[i] - y[j]
        d2 = (diff * diff).sum(axis=1)
        coef = np.where(d2 > 0, -2.0 * a * b * d2 ** (b - 1.0) / (1.0 + a * d2 ** b), 0.0)
        g = np.clip(coef[:, None] * diff, -4.0, 4.0) * alpha
        delta = np.zeros_like(y)
        np.add.at(delta, i, g)
        np.add.at(delta, j, -g)
        ii = np.repeat(i, negative)
        kk = rng.integers(0, n, len(ii))
        diff = y[ii] - y[kk]
        d2 = (diff * diff).sum(axis=1)
        coef = np.where(ii != kk, 2.0 * b / ((0.001 + d2) * (1.0 + a * d2 ** b)), 0.0)
        g = np.clip(coef[:, None] * diff, -4.0, 4.0) * alpha
        np.add.at(delta, ii, g)
        y += delta
    return y
