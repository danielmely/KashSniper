// Strategy posts collected from Reddit (owner only). Each one is turned into a Custom Bot setup that follows how that poster bets.
export const POSTS = [
  {
    id: "true-way", title: "100% True Way - No BS", file: "reddit/100-true-way.txt",
    summary: "Buy only the cheap side (40¢ or less), only while Bitcoin is moving toward it, in the middle of the 15 minutes. Same size every bet, one entry per market, no stop loss, sell at 95-99¢ or hold.",
    tester: { coin: "BTC", days: 365, amount: 100, kinds: ["cheap"], minutes: [10, 9, 8, 7, 6, 5], pct: 5, sides: "both", sizeMode: "fixed", fixed: 5, maxBet: 250, slip: 2, tp: null, tpAbs: 97, sl: 0, dayStop: 0, ddStop: 0, hrFrom: null, hrTo: null, kp: { cheap: { lo: 5, hi: 40, mom: 2, mz: 0.5, near: 1.5 } }, stack: { on: false }, sizing: "" },
    rules: [
      ["Only enter at 40¢ or less per contract", "Cheap + momentum: price range 5¢ to 40¢. The 5¢ floor skips the 1¢ \"lottery ticket\" he warns about."],
      ["No stop loss", "Stop loss is off."],
      ["Take profit between 95¢ and 99¢", "Sells when your side reaches 97¢ (middle of his range; change it in Fine-tuning), otherwise holds to settlement."],
      ["Same bet size all session", "Fixed $5 per bet, no Martingale or Kelly."],
      ["Never enter while the index trends away from the strike", "Bitcoin must have moved toward the side you buy over the last 2 minutes by at least half a typical move."],
      ["At most 1 entry per 15-minute market", "Built in: the bot bets once per market and never tops up."],
      ["Skip the first 5 minutes", "Only checks 10, 9, 8, 7, 6 and 5 minutes left."],
      ["Skip the last 2 minutes", "Never checks 2 or 1 minute left. His exception (judgement price very close to the strike) is not included."],
      ["Judgement price within a reasonable range of the strike", "Skips a market if Bitcoin is more than 1.5 typical moves from the target."],
    ],
    gaps: [
      "He reads three live price feeds (Kalshi perps, Kraken order book, Kalshi's 60-second judgement average) at millisecond speed. KashCow sees one index price once a minute in backtests, so it reads \"trending toward the strike\" more coarsely.",
      "Discipline and bankroll size (his main point) are up to you: he blew a $10 account at $5 a bet. Start with a bankroll of at least 20 bets.",
    ],
  },
  {
    id: "rsi-pullback", title: "RSI Pullback", file: "reddit/rsi-pullback.txt",
    summary: "Momentum entries on RSI crosses: buy YES when the 1-minute RSI crosses above 50 with the 5-minute RSI at 60 or more (NO is the mirror), between 3 and 10 minutes left, asks 30-70¢. Exits when the 1-minute RSI turns back against it or a 25¢ loss.",
    tester: { coin: "BTC", days: 365, amount: 100, kinds: ["rsi"], minutes: [10, 9, 8, 7, 6, 5, 4, 3], pct: 5, sides: "both", sizeMode: "fixed", fixed: 5, qty: 5, maxBet: 5, slip: 2, tp: null, tpAbs: 0, sl: 25, dayStop: 0, ddStop: 0, hrFrom: null, hrTo: null, kp: { rsi: { lo: 30, hi: 70, p: 14, p5: 4, c5: 60, x1: 45, spread: 3, maxPos: 3 } }, stack: { on: false }, sizing: "" },
    rules: [
      ["Rule 1: sell everything at -25 or worse", "Stop loss at 25¢ below your entry price per contract. The post does not say if -25 is cents, dollars or percent; cents per contract is the only reading that can happen with $5 bets. Change it under Stop loss."],
      ["Rule 2: sell YES if 1-minute RSI is below 45", "Built in (sell level 45)."],
      ["Rule 3: sell NO if 1-minute RSI is above 55", "Built in (the mirror, 100 minus 45)."],
      ["Enter only with no position or order in the market", "One entry per market, built in."],
      ["Fewer than 3 positions open", "Most positions open at once = 3 (paper and live bots; the tester settles each market on its own)."],
      ["3 to 10 minutes to expiry", "Checks 10, 9, 8, 7, 6, 5, 4 and 3 minutes left (once a minute, not every 30 seconds)."],
      ["Spread 3¢ or less, ask between 30¢ and 70¢", "Ask range 30-70¢ is in the tester too. The spread limit works in paper and live bots only (no spread data in the history)."],
      ["Rule 4: buy 5 YES if 1-min RSI crosses above 50 and 5-min RSI is 60 or more", "Built in."],
      ["Rule 5: buy 5 NO if 1-min RSI crosses below 50 and 5-min RSI is 40 or less", "Built in."],
      ["5 contracts, $5 per market, one entry", "Fixed 5 contracts per bet, biggest bet $5."],
    ],
    gaps: [
      "The post uses Coinbase BTC-USD candles. KashCow uses its own index price, sampled each minute, which should be close but not identical.",
      "The stored history only holds 30 minutes of prices per market, so the tester builds the 5-minute RSI from just 4 candles (not 14) and may fire at different times than the real strategy. Paper and live bots can use the full 14: raise the 5-minute RSI length to 14 in Fine-tuning, and expect them to wait about 75 minutes after each restart before the first bet.",
      "It checks once a minute, not every 30 seconds.",
    ],
  },
  {
    id: "1000-strategies", title: "1000 Strategies", file: "reddit/1000-strategies.txt",
    summary: "A backtest of 1,000 strategies on 15-minute BTC markets. Winners: buy YES when it is cheap and sell when it recovers (best: buy at 50¢, sell at 70¢), and fade sharp price moves. Losers: buying NO into a market that has already run up. Their test used mid prices with no fees or slippage, so treat the profit claims with caution.",
    bots: [
      {
        name: "Buy YES at 50¢, sell at 70¢", summary: "The post's winner: buy YES when its price dips to 50¢ or lower, sell at 70¢, otherwise hold to the end.",
        tester: { coin: "BTC", days: 365, amount: 100, kinds: ["dip"], minutes: [14, 13, 12, 11, 10, 9, 8, 7, 6, 5], pct: 5, sides: "yes", sizeMode: "fixed", fixed: 5, maxBet: 250, slip: 2, tp: null, tpAbs: 70, sl: 0, dayStop: 0, ddStop: 0, hrFrom: null, hrTo: null, kp: { dip: { lo: 30, hi: 50 } }, stack: { on: false }, sizing: "" },
        rules: [
          ["Buy YES when the price dips to 0.50", "Price dip buy on YES only: buys when YES is 50¢ or lower. The post gives no lower limit, so I used 30¢ to avoid buying near-hopeless YES. Change it in Fine-tuning."],
          ["Sell at 0.70", "Sells when YES reaches 70¢, otherwise holds to settlement."],
          ["Never buy NO late / NO into a run-up", "YES only, so it never buys NO."],
          ["Simple beats complicated", "No extra filters (no volume, spread or momentum conditions)."],
          ["Size matters (size 100 or more)", "Not copied: their size 100 was on a $10,000 test. Here it is a fixed $5 a bet; raise it as you gain confidence."],
        ],
      },
      {
        name: "Fade the panic", summary: "Bets against a sharp one-minute price move (5¢ or more) and sells when it gives back that move.",
        tester: { coin: "BTC", days: 365, amount: 100, kinds: ["panic"], minutes: [14, 13, 12, 11, 10, 9, 8, 7, 6, 5], pct: 5, sides: "both", sizeMode: "fixed", fixed: 5, maxBet: 250, slip: 2, tp: null, tpAbs: 0, sl: 0, dayStop: 0, ddStop: 0, hrFrom: null, hrTo: null, kp: { panic: { lo: 10, hi: 90, thr: 5, win: 1 } }, stack: { on: false }, sizing: "" },
        rules: [
          ["Fade the extreme move, lean against short-term momentum", "If the price dropped sharply it buys YES, if it jumped sharply it buys NO."],
          ["Panic threshold 0.03 to 0.10", "A move of at least 5¢ in a minute (the middle of their best range). Adjust it between 3 and 10."],
          ["The book reprices", "Sells when the price wins back the move it just made. The post does not give an exit, so this is my choice."],
        ],
      },
    ],
    gaps: [
      "Their test used mid-price fills with no fees and no slippage. Real fills pay the spread and Kalshi's fee on every trade, which hits a strategy with 5,000 trades a month very hard. KashCow's tester includes both, so expect much smaller numbers than +56.6%.",
      "The post does not say exactly how \"panic\" or the exit is defined, so the Fade the panic bot is my reading of it.",
      "Their \"final 30 minutes to 2 hours\" finding does not fit a 15-minute market, so I applied it as a general rule: no NO bets into a run-up.",
      "Their results cover one 30-day window ending 2026-04-20. Run it over a full year in the tester before trusting it.",
    ],
  },
];
