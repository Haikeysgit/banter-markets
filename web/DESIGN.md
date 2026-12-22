---
name: Banter Markets
description: Group-chat arguments turned into live football prediction markets among friends, settled on Stellar testnet.
colors:
  ground: "#F5F6F3"
  card: "#FFFFFF"
  sunk: "#EEEFEB"
  well: "#EFF0EC"
  line: "#E5E6E2"
  line-strong: "#D4D6D0"
  ink: "#141619"
  ink-lit: "#30343A"
  ink-deep: "#0B0C0E"
  ink-card: "#16181B"
  mute: "#5A5E65"
  soft: "#62666D"
  avatar: "#ECEDEA"
  volt: "#CBF23D"
  volt-tint: "#EAF7BF"
  volt-tint-hover: "#DDF09A"
  yes: "#23703C"
  yes-soft: "#E5F0E3"
  yes-line: "#BFDBC3"
  no: "#A9322C"
  no-soft: "#F7E3DE"
  no-line: "#EBC0B8"
  amber-soft: "#F6EAD4"
  amber-ink: "#7A4D0F"
typography:
  display:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "44px"
    fontWeight: 800
    lineHeight: 1.02
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 800
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  money-lg:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  title:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 500
    lineHeight: 1.45
    fontFeature: "tnum"
  small:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 600
    lineHeight: 1.45
    fontFeature: "tnum"
  data-mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.3
  tag:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "0em"
rounded:
  tag: "6px"
  sm: "8px"
  quick: "10px"
  control: "12px"
  md: "14px"
  bubble: "16px"
  lg: "20px"
  sheet: "24px"
  photo: "28px"
  full: "999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "7": "28px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.card}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    height: "48px"
    padding: "0 20px"
  button-ghost:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "48px"
    padding: "0 20px"
  button-send:
    backgroundColor: "{colors.volt}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    size: "48px"
  button-close:
    backgroundColor: "{colors.sunk}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    size: "36px"
  button-close-hover:
    backgroundColor: "{colors.line}"
  quick-amount:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    rounded: "{rounded.quick}"
    padding: "8px"
  pill-yes:
    backgroundColor: "{colors.yes-soft}"
    textColor: "{colors.yes}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
  pill-no:
    backgroundColor: "{colors.no-soft}"
    textColor: "{colors.no}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
  chip:
    backgroundColor: "{colors.volt-tint}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    padding: "7px 12px"
  chip-hover:
    backgroundColor: "{colors.volt-tint-hover}"
  unread-count:
    backgroundColor: "{colors.volt}"
    textColor: "{colors.ink}"
    typography: "{typography.tag}"
    rounded: "{rounded.full}"
    height: "22px"
    padding: "0 6px"
  count-pill:
    backgroundColor: "{colors.volt-tint}"
    textColor: "{colors.ink}"
    typography: "{typography.tag}"
    rounded: "{rounded.full}"
    padding: "3px 9px"
  note-amber:
    backgroundColor: "{colors.amber-soft}"
    textColor: "{colors.amber-ink}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
  tag-single-source:
    backgroundColor: "{colors.amber-soft}"
    textColor: "{colors.amber-ink}"
    typography: "{typography.tag}"
    rounded: "{rounded.tag}"
    padding: "3px 7px"
  tag-demo:
    backgroundColor: "{colors.sunk}"
    textColor: "{colors.mute}"
    typography: "{typography.tag}"
    rounded: "{rounded.tag}"
    padding: "3px 7px"
  avatar:
    backgroundColor: "{colors.avatar}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    size: "30px"
  player-face:
    backgroundColor: "{colors.sunk}"
    rounded: "{rounded.full}"
    size: "48px"
  card:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.lg}"
    padding: "14px"
  balance-card:
    backgroundColor: "{colors.ink-card}"
    textColor: "{colors.card}"
    rounded: "{rounded.lg}"
    padding: "16px"
  balance-action:
    backgroundColor: "{colors.volt}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    size: "36px"
  amount-well:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.bubble}"
    padding: "12px 16px"
  sheet:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.sheet}"
    width: "440px"
---

# Design System: Banter Markets

## Overview

**Creative North Star: "The Volt Ledger"**

A premium light-mode fintech surface with real physical depth, built for friends settling football arguments with money. Everything sits on a crisp near-white ground; white cards rise from it, controls press into it, and inputs sink below it. Near-black ink carries the weight (primary buttons, own chat bubbles, the balance card), and one lime-volt accent appears in a handful of fixed places so it always reads as "this is where money moves, or where you are".

The world refuses the sportsbook's dark-navy neon board and the white-and-blue banking default. It is not cream, not flat, and not noisy. Football arrives through real pictures, not decoration: player cut-outs on player markets, club badges on team markets and fixtures, a crowd photo on the landing page. Depth is 2D-honest: light from above, layered neutral shadows, a lit top edge, recessed wells. No 3D objects, no perspective, no coloured glow halos.

**Key Characteristics:**
- Near-white ground, white raised cards, near-black ink, one lime-volt accent in fixed places.
- Three elevation levels plus a lit top edge; recessed wells for rule, score, amounts and inputs.
- Tactile buttons: lit top, darker bottom lip, press sinks 1px.
- YES green and NO red as tinted pressable pills, always labeled in words.
- Manrope everywhere with tabular figures, status tags included; JetBrains Mono only for data.
- Player faces and club badges from the settlement data source on every market.
- Dollars first with thousands separators, naira estimate beside it, a small mono rate after that.

## Colors

A neutral, slightly green-grey light palette where ink does the heavy lifting and lime volt is rationed.

### Primary
- **Ink** (#141619): body text, primary buttons, own chat bubbles, agent avatar, crests, active filter chip, focus ring, profile toggle. **Ink Lit** (#30343A) on top and **Ink Deep** (#0B0C0E) at the lip give buttons and own bubbles their shape. **Ink Card** (#16181B) is the solid base painted under the balance card gradient so it never shows ground if the gradient fails.
- **Volt** (#CBF23D): the single accent. Allowed only on: the corner glow of a page's one dark card (see The One Dark Piece Rule), the balance card's three action circles, the chat send button, unread counts on the Circles list, the active tab's top bar (22 by 3px), and the balance card's corner light (lime radial at .42 alpha inside the card art). Never text, never a border on light ground, never a fill for a primary button.
- **Volt Tint** (#EAF7BF) with ink text: argument chips in the composer, count pills ("3 live"), the invite crest, the new-bet flash. **Volt Tint Hover** (#DDF09A): chip hover.

### Secondary (outcomes)
- **Yes** (#23703C) on **Yes Soft** (#E5F0E3), edged **Yes Line** (#BFDBC3): YES pills, YES win panel, chance figure, odds chart stroke, money in, settled stamp, success circles.
- **No** (#A9322C) on **No Soft** (#F7E3DE), edged **No Line** (#EBC0B8): NO pills, NO win panel, inline errors, losses on the leaderboard.
- **Amber Soft** (#F6EAD4) with **Amber Ink** (#7A4D0F) text: the "Single source" tag, warning strips (risky bet, testnet address) and the odds-moved note. Amber text is always Amber Ink.

### Neutral
- **Ground** (#F5F6F3): page background under a soft white radial light at the top of the viewport; also the amount well fill.
- **Card** (#FFFFFF): raised surfaces, tab bar, composer, sheets.
- **Sunk** (#EEEFEB) and **Well** (#EFF0EC): hover fills, close button, segmented track, rule and score wells, address box, disabled option rows.
- **Line** (#E5E6E2) and **Line Strong** (#D4D6D0): hairline borders, dividers, ghost button and filter edges, grab handle.
- **Mute** (#5A5E65) and **Soft** (#62666D): secondary text, naira estimates, meta rows, inactive tabs.
- **People** (#4B4FC4, #2563A8, #0F6E78, #8A3B8F, #8A5A12, #4A5766, #6D3FC0, #9A3A78) with white initials (5.9:1 or better): each person keeps one of these, worked out from their handle, on every avatar. None is close to YES green, NO red or volt.

### Named Rules
**The One Dark Piece Rule.** A page that is otherwise plain leads with one ink card carrying the volt corner glow: the balance on Home, your record on Profile, the leader on a table, the circle's name in group info. Never two on a page, and Circles, chat and Matchday go without (owner, 2026-12-22).

**The Rationed Volt Rule.** Volt marks where money moves or where you are, nothing else. If a new surface wants volt, it takes it from the list above or does without.

**The Ink Carries Weight Rule.** Primary actions are near-black, never coloured. A second primary colour is not introduced.

**The Labeled Outcome Rule.** YES and NO always carry the word "Yes" or "No" (or YES/NO) next to the colour. Colour alone never tells the side.

## Typography

**Body and display font:** Manrope (system-ui, sans-serif fallback), weights 400 to 800. Heavy 800 for questions, money and headings gives the confident fintech voice. `font-variant-numeric: tabular-nums` is set on the body, so every price, payout, pot, balance and odds figure lines up.

**Data font:** JetBrains Mono (ui-monospace fallback), 500 to 600. Only for data: the naira rate, tx hashes and links, leaderboard ranks and podium place, chart axis labels, Stellar addresses and the address field. Never headings, body, questions, money or tags.

### Hierarchy
- **Display** (800, 44px phone / 76px laptop, lh 1.02, -0.035em, max 11 to 12ch): landing headline only.
- **Headline** (800, 22 to 24px, -0.02em): greeting handle, receipt question; done-state headings at 20px.
- **Money large** (800, 28 to 32px, -0.02em): balance (30px), win amount (28px), amount input (32px), chance on the full market card (24px).
- **Title** (800, 16px, lh 1.25, -0.01em): market question on cards; 18px in the bet sheet, 20px as sheet titles, 18px screen bar titles.
- **Body** (15px, lh 1.45): running text; 14.5px for chat bubbles and list titles (700).
- **Small** (600, 12 to 12.5px): meta rows, facts, sub-lines, naira estimates. Section heads are 13px 700 Mute with an optional link on the right.
- **Tag** (700, 11.5px, sentence case, no letter-spacing): status tags ("Demo", "Single source", "Later"), count pills and unread counts (800).
- **Data mono** (600, 11 to 13px): rate, tx hashes, ranks, chart axis, addresses.

**The Heading Stands Alone Rule.** Nothing sits above a heading as a label: no eyebrow, no kicker, no tag over a question. Market type and status live in the meta row or a tag beside or below.

## Layout

Phone first at 390px inside a 480px max column; laptop from 1024px.

- **Phone:** single column, 16px screen padding, 12px gap between stacked cards. Sticky translucent top bar (14px 16px padding, 10px backdrop blur). Fixed bottom tab bar with four tabs (Home, Circles, Matchday, Profile), hidden on Landing and in any circle chat, where the composer takes the bottom edge. Sheets rise from the bottom with a 24px top radius and a grab handle.
- **Laptop (min-width 1024px):** a 1280px max shell in three columns: left rail 240px (wordmark, nav, mini balance card pinned at the bottom), main column, right side panel 320px. Rail and side are sticky full-height with hairline borders. The tab bar is gone. Screen padding becomes 20px 28px. Matchday markets go two-up. Sheets become centred dialogs, 440px max, 24px radius all round, 26px top padding, no grab handle. Landing drops the rails and goes copy left, photo with floating demo right (1.05fr / 0.95fr, 56px gap).
- **Spacing rhythm:** 4, 8, 12, 16, 20, 28px, with 6, 10 and 14px inside dense components (chip gaps, card padding).

## Elevation & Depth

Light comes from above. Every raised surface gets the **lit top edge** (`inset 0 1px 0 rgba(255,255,255,.85)`) plus one of three neutral elevation levels. All shadow colour is neutral ink (rgba 18,18,20) or black; nothing glows in colour.

**Shadow Vocabulary:**
- **e1** (`0 1px 1px rgba(18,18,20,.06), 0 3px 6px -1px rgba(18,18,20,.07), 0 14px 28px -14px rgba(18,18,20,.18)`): ordinary cards, lists, compact markets at rest, active rail item.
- **e2** (`0 1px 1px rgba(18,18,20,.07), 0 6px 12px -3px rgba(18,18,20,.10), 0 26px 48px -20px rgba(18,18,20,.30)`): full market card, receipt, profile card, hovered compact market (with a 2px lift), podium first, rail mini balance, landing photo.
- **e3** (`0 2px 4px rgba(18,18,20,.08), 0 18px 40px -10px rgba(18,18,20,.28), 0 40px 80px -24px rgba(18,18,20,.30)`): balance card, sheets and dialogs, the landing market card and receipt floating over the photo.
- **Well** (`inset 0 2px 4px rgba(18,18,20,.09), inset 0 0 0 1px rgba(18,18,20,.05)`, border transparent): rule text, score, segmented track, amount well, chat input, address field and box.
- **Floating chrome:** tab bar and composer cast upward (`0 -1px 0 rgba(18,18,20,.06), 0 -12px 30px -16px rgba(18,18,20,.25)`); the top bar casts a faint line below.

Avatars, crests and the logo mark are lit domes (`inset 0 1px 0 rgba(255,255,255,.28), inset 0 -2px 0 rgba(0,0,0,.12), 0 2px 6px -2px rgba(18,18,20,.35)`). Player faces sit in a soft grey dome; club badges carry a 1px neutral drop shadow.

**The Pressed Into Ground Rule.** Anything you type into or read as a fixed fact (amounts, addresses, rules, scores) is recessed; anything you tap is raised. A surface is never both.

## Shapes

Rounding grows with the surface: tags 6px, logo mark 8px, quick amounts and crests 10px, buttons, icon buttons and rule wells 12px, YES/NO pills, segmented track, inputs and the send button 14px, amount well, win panel, option rows, chat bubbles and score 16px, cards 20px, sheets 24px, landing photo 28px, chips, pills, avatars, faces and the close button fully round. Chat bubbles cut one corner to 6px on the speaker's side. Borders are 1px hairlines; the balance card has none. Icons are one SVG stroke family: 24px grid drawn at 20px, 1.8 stroke, round caps and joins.

## Components

### Buttons
Pressable, physical, ink-weighted.
- **Primary:** 48px tall, 12px radius, 15px 700, ink gradient (Ink Lit to Ink to Ink Deep), lit top `inset 0 1px 0 rgba(255,255,255,.16)`, bottom lip `inset 0 -2px 0 rgba(0,0,0,.18)`, drop `0 1px 2px rgba(0,0,0,.2), 0 8px 18px -6px rgba(0,0,0,.28)`. Hover brightens 8%. Disabled at 45% opacity.
- **Ghost:** same size, white, 1px Line Strong border, lit top, faint bottom lip. Hover fills Sunk.
- **Send:** 48px square, 14px radius, volt fill with ink icon.
- **Close:** 36px Sunk circle, top-right of every sheet at every width (12px inset), hover Line. Sheet titles reserve 44px on the right for it.
- **Press (buttons, YES/NO pills, quick amounts):** `translateY(1px)` with `inset 0 2px 4px rgba(0,0,0,.14)`. The button sinks; it does not scale.
- Labels say what they do: "Confirm bet", "Withdraw", "Create market", "Create circle", "Copy address". Passkey actions carry the device icon (see Passkey).

### Imagery
Pictures come from the same football data source that settles markets (TheSportsDB). Club crests and player photos remain the rights-holders' property; a real launch needs licences.
- **Player face** (`.face`): 48px round cut-out, top-anchored, on a soft grey dome. 40px in compact cards. Used on player markets.
- **Club badge pair** (`.pair` of `.badge`): two 30px badges, the second overlapping by 6px, on team markets; 22px in fixture headers. When a badge is missing, a lettered `.crest` (rounded square in the club colour, white three-letter code) stands in.
- **Receipt score:** home badge and away crest at 40px either side of the score.
- **Landing photo** (`.photo`): 28px radius, e2, 300px tall phone / 560px laptop, a credit pill top-right (11px white on `rgba(10,11,12,.55)`). The chat bubbles, market card and receipt float over its lower part (`.over`).

### Market card (signature)
Raised e2 card, 14px padding. Top to bottom:
1. **Header:** player face or badge pair, question (title, 16px 800) and fixture sub-line (12.5px Mute), chance right-aligned (YES percent in Yes green, 24px 800, "chance" beneath).
2. **Odds chart:** 38px line of YES chance over time, 2px non-scaling stroke in Yes, over a faint green fade; mono axis below ("52% Mon" left, "now 62%" right with the figure in Yes).
3. **Rule well:** recessed, 12px text (lh 1.4, 7px 10px padding), says exactly how it settles, what counts, what voids.
4. **YES/NO pills:** two columns, 8px gap; "Yes 62¢" (15px 800) over "$10 pays $16.07" (11.5px 600). Card buttons always say "pays", never "wins". Tinted gradients (#EEF6EC to #DDEBDA, #FBEDE9 to #F3D9D3), 1px tone line, lit top, bottom lip; hover lifts 1px, press sinks 1px.
5. **Meta row** above a hairline: pot (ink 700) with naira estimate; right side the faces stack (22px, -7px overlap, 2px white ring), "6 in" and time left.

**Compact market** (Home, Matchday, side panel): face (40px) or badge pair, question 14.5px 700, chance 18px, optional Single source tag below, YES/NO pills without the payout line, meta with icons. **Draft market** (the agent's card in chat): dashed border; the claim rewritten as a clear market question ("Will Arsenal beat Chelsea?"); fixture, league and time sub-line; Single source tag when needed; rule well; "Opening chance N%" line; "Create market" primary and "Not now" ghost (40px). Once created the border goes solid, the buttons become Yes/No price chips, and a system line "You opened this market" follows.

### Bet sheet
Bottom sheet (phone) or 440px dialog (laptop), e3, 18px side padding, close button.
- Question at 18px, "Closes Sat 20 Dec, 17:30" beneath.
- **Side switch:** recessed track; the active segment rises white in its side's colour.
- **Amount well:** recessed, "$" in Soft at 28px, input at 32px 800.
- **Quick amounts:** $10, $50, $100, "$500 max".
- **Inline errors** (No red, 12.5px 600, under the well; Confirm disabled): over $500 ("The most you can bet on one market is $500."), over balance, over the $1,000 daily limit counting bets and withdrawals ("That would pass your $1,000 daily limit. $X left today."), sub-cent amounts ("Use dollars and cents, like 12.50.").
- **Payout panel:** side-tinted, "Payout if YES" over the amount at 28px in the side colour, then "Includes your $Y stake · profit $Z"; right side "Locked when your bet confirms" and the naira estimate.
- **Facts:** price after your bet, network fee "Paid by Banter", balance after.
- **Risky-bet warning:** amber strip when the bet is over half the balance.
- **Confirm:** full-width primary, device icon, "Confirm bet"; while signing "Confirm on your device…". The quote freezes on Confirm; if execution would pay under 95% of it, nothing is charged and an amber note (13px 600, Amber Ink on Amber Soft, 12px radius) reads "Odds moved while you confirmed. Your payout is now $X (was $Y). Nothing was charged. Still bet?", and the button becomes "Bet at the new price". Done: Yes-soft check circle, "You're in.", payout line, tx link.

### Balance card and money sheet
Ink card art (Ink Card base, radial ink gradient, volt corner light at .42), white text, e3, no border. "Balance (test USD)", balance at 30px, the money line, a "Ledger" link top right. Three actions, **Add money**, **Withdraw**, **Receive**: 36px volt circles with 17px ink icons over 12.5px 700 labels; hover lifts the circle 2px, press sinks 1px. On laptop a smaller copy pins to the bottom of the rail.

Money sheet panes (same sheet rules, close button):
- **Add money:** raised option rows (crest, title, one line, chevron): free test dollars, deposit from a Stellar wallet, bank transfer in naira (disabled, Sunk fill, "Later" tag).
- **Withdraw:** amount well (same inline errors for balance and the daily limit, plus a Stellar address check), live naira line with the small rate beneath it, quick amounts $50, $100, $500, Max, mono address field in a well, facts (fee paid by Banter, arrival, balance after), inline No-red error, primary "Withdraw" with the device icon.
- **Receive:** recessed mono address box, ghost "Copy address", amber testnet warning.

### Receipt and leaderboard
- **Receipt:** e2 card, "Settled YES" stamp (Yes on Yes Soft, full round), question at 22px, score well with badges, rule well with the evidence line. Winners read "Paid $20.69" (Yes 800) with "profit $8.69" (12px Mute) beneath and a payout tx link; losers read "Lost" in Mute.
- **Table:** opens as a panel, from the trophy in a circle's bar (that circle only) and the Table pill on Matchday (public markets only). The leader sits on the ink card with their record and profit; with nobody in profit it reads "Top spot is open" and the rows lose their numbers. Rows show rank, avatar, record ("6 of 8 right") and profit in Yes ("+$71") or losses in No ("−$9"); your own row is Volt Tint.
- **Panel:** a full-height page beside the chat, 400px docked right on laptops and the whole screen on phones, with its own bar and scroll. Group info and tables use it; sheets stay for short tasks.

### Circles
- **List:** card list rows with a crest (club-colour square, initials), name (14.5px 700), last message (12.5px Mute, one line), and on the right the time (11.5px 600 Mute) over a volt unread count or a "N live" count pill. A "New circle" primary button sits under the list with a one-line note about invite links.
- **New circle sheet:** title, one line, name field (12.5px 700 Mute label, recessed input) with inline errors ("Give it at least 3 characters.", "You already have a circle with that name."), a "Banter listens to arguments" toggle row, facts (Members: Up to 50; Who can join: Invite link only), primary "Create circle" disabled until valid. Done: check circle, "Circle created", the invite link in an address well, ghost "Copy link" and "Share" side by side, primary "Open circle".
- **Circle chat:** any circle opens its own chat; a new one shows an empty-state card ("It's just you for now", a line, ghost "Copy invite link").

### Chat
- **Friend bubble:** white, hairline, 16px radius with 6px bottom-left, sender name 12px 700 Mute, small float shadow, max 78% width, neutral avatar beside.
- **Own bubble:** ink gradient, white text, 6px bottom-right, right-aligned.
- **Agent line:** not a bubble. Ink "B" avatar, "Banter" in ink 700 then the message in Mute, 13.5px.
- **System line:** centred white pill, 12px 600, "@ada took NO · $15.00" with the side word coloured.
- **Composer:** fixed bottom, white, volt-tint argument chips above a recessed input and the volt send button.

### Navigation
- **Tab bar (phone):** four tabs, 11px 600 labels under 20px icons. Inactive Soft, active Ink with the volt bar along the tab's top edge.
- **Rail (laptop):** 240px, nav rows 12px radius; the active row rises white with the lit top edge and e1. No marker bar.
- **Filters:** full-round chips with Line Strong border; active is ink filled with white text.

### Passkey
Copy lets the device decide and never names a method: "Your device's passkey signs every bet.", "Confirm on your device", "Sign up with passkey". The icon follows the device: face scan on iPhone and iPad, fingerprint elsewhere.

### Money and limits
- Dollars first, two decimals, thousands separators: "$1,184.50". Ledger signs: "+$20.70" (Yes), "−$10.00" (ink).
- Naira estimate in Mute 500: "≈ ₦1,782,670", grouped, no decimals.
- Rate after it, mono 11px 600 at 85% opacity, 6px gap: "₦1,505/$". Never the words "street rate". Hide naira and rate when the rate is over 6 hours old.
- Odds as cents ("62¢"), chance as percent ("62%").
- Payouts include the stake and say so: "Payout if YES", "$10 pays $16.07", "Paid $20.69" with the profit beside it.
- Limits: $500 per bet, $1,000 per day. Users can lower them, not raise them.

## Do's and Don'ts

### Do:
- **Do** keep the ground #F5F6F3, cards white, and primary actions ink #141619.
- **Do** keep volt #CBF23D to the balance actions, the send button, unread counts, the active tab bar and the balance corner light; its tint #EAF7BF to chips and count pills.
- **Do** put a player face on player markets and a club badge pair on team markets and fixture headers, with a lettered crest as the fallback.
- **Do** keep every person avatar neutral (#ECEDEA with ink initials).
- **Do** write YES and NO in words on every pill, panel and system line.
- **Do** use tabular figures and thousands separators for every number: "$1,184.50 ≈ ₦1,782,670 ₦1,505/$".
- **Do** give every raised surface the lit top edge plus e1, e2 or e3, and every input or fixed fact the well.
- **Do** make taps sink 1px on press.
- **Do** give every sheet a visible 36px close button at every width.
- **Do** show an over-limit amount as an inline No-red error and disable the confirm button.
- **Do** say "pays" and show profit next to any payout; never "wins".
- **Do** label synthetic people and data DEMO.

### Don't:
- **Don't** use emojis anywhere; icons are SVG from the one stroke family.
- **Don't** add coloured glow shadows or halos; shadows are neutral only.
- **Don't** use white-and-blue, cream, or a dark neon board.
- **Don't** use volt as text, as a border on light ground, or to fill a primary button.
- **Don't** rely on green and red alone for YES and NO.
- **Don't** set amber-coloured text on amber soft; use Amber Ink #7A4D0F.
- **Don't** use JetBrains Mono for headings, body, questions, money or tags.
- **Don't** put an eyebrow, kicker or tag above any heading.
- **Don't** name a passkey method (Face ID, fingerprint, Windows Hello) in copy.
- **Don't** show the words "street rate" in the UI.
