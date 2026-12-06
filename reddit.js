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
];
