---
order: 2
num: "02"
meta: "Kriti '26"
title: "Systematic Alpha Engine"
summary: "Regime-aware long-only equity strategy on Indian market data, with a genetic-algorithm portfolio optimiser."
result: "silver medal · kriti '26"
tags: ["python", "quant", "optimisation"]
highlights:
  - "Regime-aware: the strategy adapts to the detected market regime."
  - "Long-only equity portfolio built on Indian market data."
  - "Portfolio weights tuned by a genetic-algorithm optimiser."
  - "Backtest 2010–2019 (31 Dec 2010 to 1 Jan 2020; strategy v5, not live performance): CAGR 29.3%, annualised volatility 15.8%, max drawdown −21.3%."
  - "Backtest 2010–2019 vs Nifty 500 (v5): information ratio 1.36, up-capture 116%, down-capture 22%."
  - "Silver medal at Kriti '26."
gallery:
  - src: "/projects/systematic-alpha-engine/results-v4-1.webp"
    alt: "Version 4.1 backtest results, 2010 to 2020: equity curve with defensive periods shaded (CAGR 26.0%, max drawdown −21.3%), drawdown chart, market breadth with regime switch, and breadth divergence score"
    width: 1100
    height: 1100
---

## The problem

Most stock strategies do well when the market is rising and give much of it back when it falls. The task for Kriti '26 was to build a long-only equity strategy on Indian market data, meaning one that only buys stocks and never bets against them, and to report how it behaves against a broad benchmark, the Nifty 500. Long-only makes the hard part obvious: you cannot hedge by shorting, so protection has to come from what you hold and when you hold less.

Two practical questions follow. First, which stocks deserve a place in the portfolio at any given time? Second, how should the strategy behave when the market as a whole turns weak, and how much capital should each stock get?

## The approach

We split the strategy into small, separately testable steps, each answering one of those questions.

Selection starts at the sector level. Each sector is placed as high or low on two indexes, one weighted by market capitalisation and one volatility-based, relative to the median sector. That gives four quadrants, and the strategy draws stocks from three of them and skips the low-low group. Inside each quadrant, stocks are ranked on features chosen for that quadrant, such as momentum measures in one and recovery or accumulation measures in others.

To decide how defensive to be, the strategy watches market breadth, which is the share of stocks trending up. When a fast and a slow moving average of breadth cross by a set margin, the strategy switches to a defensive regime that holds fewer stocks and ranks them with its own feature set. An EMA (exponential moving average) trend signal, volume-based exit checks and a volatility-scaled stop loss decide when to sell.

Finally, a genetic-algorithm optimiser chooses portfolio weights. It evolves a population of candidate weight sets over several generations, scoring each with a Kelly-style growth measure, a modern-portfolio-theory floor on risk-adjusted return, and a penalty for putting too much weight in one cluster of correlated stocks (hierarchical risk parity).

## What we built

The code is a single Python pipeline. It first builds sector-level market-cap and volatility indexes from a large price file, then runs a daily backtest.

Rebalancing happens every three months, with emergency rebalances if the portfolio drops too low in holdings. In normal conditions it holds up to 100 stocks and in defensive mode up to 25, with a 20% cap per sector. To avoid look-ahead bias, every signal is lagged by one day and trades decided at the close are executed the next day (T+1). Each trade pays commission, so the results include transaction costs.

![Version 4.1 backtest chart](/projects/systematic-alpha-engine/results-v4-1.webp "Version 4.1 backtest, 2010 to 2020: equity curve with defensive periods shaded, drawdown, market breadth and a breadth divergence score. This is an earlier version than the v5 numbers quoted in the text.")

The code also produces the reporting the competition asked for: CAGR (compound annual growth rate), annualised volatility, maximum drawdown, information ratio, up and down capture against the Nifty 500, and rolling outperformance over one, three and five years.

## Results

These are backtest results on historical data, not live performance. For strategy version 5, from 31 December 2010 to 1 January 2020:

- CAGR of 29.3%, with annualised volatility of 15.8%.
- Maximum drawdown of -21.3%.
- Information ratio of 1.36 against the Nifty 500.
- Up-capture of 116% and down-capture of 22%, meaning the strategy caught more than the benchmark's gains in rising months and about a fifth of its losses in falling months.
- Rolling outperformance over the Nifty 500 averaged roughly 28% a year across one, three and five year windows. The worst one-year window trailed by 15.2%, while the worst three-year and five-year windows were still ahead by 7.5% and 13.3% a year.

The chart above is the earlier version 4.1, which reported a CAGR of 26.0%. The strategy won a silver medal at Kriti '26.

Live trading would also face costs and market impact that a model only approximates, so these figures show how the method behaved on past data, not what it will earn.

## What I learned

The main takeaway is that a result is only as trustworthy as its timing rules. Several fixes in the code existed purely to remove look-ahead, such as one-day signal lags and next-day execution, and they matter more than any single clever feature. The standout number is the low down-capture, which is what the regime switch was designed to deliver. Next steps would be testing on data after 2019 that was not used during tuning, and checking how sensitive the results are to the optimiser settings and cost assumptions.
