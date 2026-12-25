#!/usr/bin/env python3
"""Render docs/demo.mp4 — guide demo script B (~90s, English captions).

Every order ID, amount and hash shown comes from recorded Stellar
testnet runs on 2026-12-25 (docs/ai-task-demo.md for the buy/denial,
docs/judge.md clean-checkout run for the approval). Frames are rendered
with PIL and encoded with ffmpeg; no tokens, keys or .env content.
"""
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 720
BG = (13, 17, 23)
FG = (230, 237, 243)
ACCENT = (88, 196, 255)
GREEN = (63, 185, 80)
RED = (248, 81, 73)
AMBER = (210, 153, 34)
MUTED = (139, 148, 158)
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
SANS_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
SANS = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

# (duration_seconds, title, [(text, color)], caption)
FRAMES = [
    # 0-12s problem
    (4, "Allowance402 - a spending budget for AI agents", [
        ("Task: research assistant, buy one timestamped dataset.", FG),
        ("Budget: 5 XLM/day. This purchase: at most 0.6 XLM.", FG),
        ("", FG),
        ("Recorded Stellar testnet runs, 2026-12-25.", MUTED),
        ("Order IDs and hashes in this video are the real ones.", MUTED),
    ], "I want my AI to buy data - but not with my whole wallet."),
    (4, "The problem", [
        ("A small hot wallet caps the balance...", FG),
        ("", FG),
        ("  wallet balance        100 XLM", AMBER),
        ("  daily limit             5 XLM", FG),
        ("  THIS purchase cap     0.6 XLM   <- can a wallet say this?", RED),
    ], "A small wallet limits the balance. It cannot express a per-purchase price cap."),
    (4, "The purchase contract", [
        ("buy_api carries a contract:", FG),
        ("", FG),
        ('  maxAmountMinor = 6000000   (0.6 XLM)', ACCENT),
        ("  expected asset / merchant / resource from the quote", FG),
        ("  checked against the fresh quote BEFORE paying", FG),
    ], "Allowance402 adds a purchase contract: this buy may cost at most 0.6 XLM."),
    # 12-32s buy at 0.5
    (5, "The assistant picks its tools", [
        ("[assistant] First check the budget: get_budget", FG),
        ("[tool result] dailyLimit=5 XLM  remainingToday=5 XLM", GREEN),
        ("[assistant] Then price the dataset: get_quote", FG),
        ("[tool result] quote price=0.5 XLM  asset=XLM", GREEN),
        ("              network=stellar-testnet  resource=/insight", MUTED),
    ], "The assistant checks its budget, then gets a quote: 0.5 XLM."),
    (5, "Buying under the cap", [
        ("[assistant] 0.5 is within my 0.6 cap. Buying with a", FG),
        ("            purchase contract.", FG),
        ("[MCP tool call] buy_api {maxAmountMinor: 6000000, ...}", ACCENT),
        ("", FG),
        ("[tool result] decision=approved  status=delivered", GREEN),
        ("              order=ord-my2nrwyx-88e016fb  paid=0.5 XLM", GREEN),
    ], "It buys with the contract attached. Approved, paid, delivered."),
    (5, "Real merchant response", [
        ('[merchant response] dataset="fixed sample data (not live)"', FG),
        ("  generatedAt=2026-12-25T07:17:59.370Z", MUTED),
        ("  metric=sample settlement latency: 5s, fee 100 stroops", FG),
        ("", FG),
        ("[conclusion] Per-request agent payments are practical", ACCENT),
        ("  on Stellar - ~5s settlement, 100-stroop fee.", ACCENT),
    ], "The data comes back with a timestamp, and the assistant cites its source."),
    (5, "Settled on testnet", [
        ("tx = 55f18f3290fd576095d9b2dc4db4a5d1677f392a28e1f", FG),
        ("     baad13fa85cfbdf6aa87", FG),
        ("", FG),
        ("paid 0.5 XLM, fee 100 stroops, status delivered", GREEN),
        ("order ord-my2nrwyx-88e016fb, within the 0.6 cap", FG),
    ], "One settled transaction, verifiable by anyone on Horizon."),
    # 32-50s price rise denial
    (6, "Now the price moves", [
        ("[merchant] price changed to 0.7 XLM (simulated repricing)", AMBER),
        ("", FG),
        ("  wallet balance        plenty", FG),
        ("  daily budget          5 XLM, untouched", FG),
        ("  this purchase cap     0.6 XLM", RED),
        ("  new quote             0.7 XLM", RED),
    ], "Same task, new quote: 0.7 XLM. The wallet has money - but the cap says no."),
    (6, "Denied before any payment", [
        ("[MCP tool call] buy_api {maxAmountMinor: 6000000, ...}", ACCENT),
        ("[tool result] decision=denied  status=denied", RED),
        ("              order=ord-my2nrww2-23d8ebdc  hash=none", RED),
        ("", FG),
        ("reason: quote 0.7 XLM is 0.1 XLM above this purchase's", FG),
        ("authorized maximum of 0.6 XLM; no reservation or", FG),
        ("payment was made.", FG),
    ], "Denied before reserving or paying - with the reason spelled out."),
    (6, "Budget unchanged", [
        ("[MCP tool call] get_budget", FG),
        ("[tool result] remainingToday=5 XLM", GREEN),
        ("              (unchanged, nothing reserved/paid)", GREEN),
        ("", FG),
        ("Owner approval cannot raise this per-purchase cap.", AMBER),
    ], "Budget unchanged. Not even owner approval can raise the cap."),
    # 50-70s human approval
    (5, "A different purchase needs a human", [
        ("Owner lowers the auto-approval threshold to 0.1 XLM.", FG),
        ("Agent requests the same 0.5 XLM dataset.", FG),
        ("", FG),
        ("[tool result] decision=needs_approval", AMBER),
        ("              order=ord-my2nua0c-59491fa1", AMBER),
    ], "Above the approval threshold, the purchase waits for a human."),
    (5, "No payment before approval", [
        ("status: queued for owner approval", AMBER),
        ("payment submitted: NO", RED),
        ("tx hash: none yet", FG),
        ("", FG),
        ("The agent cannot pay first and ask later.", FG),
    ], "Before approval, no payment exists. Nothing to refund, nothing to chase."),
    (5, "Owner approves", [
        ("[owner] approve ord-my2nua0c-59491fa1  ->  HTTP 200", ACCENT),
        ("", FG),
        ('{"decision":"approved","amount":0.5,"asset":"XLM",', FG),
        (' "recipient":"GCUGDHXN...R4UTFK", ...}', MUTED),
    ], "The owner approves in the dashboard. Only now does payment happen."),
    (5, "Delivered after approval", [
        ("[tool result] status=delivered  paid=0.5 XLM", GREEN),
        ("tx = 48ac7aeb625d6eaf0f01b9b7a17ef1f9a2a5116ed2e8", FG),
        ("     045122d95c8b7519e307", FG),
        ("fee 100 stroops (actual)", GREEN),
    ], "Approved, settled, delivered - exactly one payment."),
    # 70-90s Horizon + table + close
    (5, "Verify on Horizon", [
        ("horizon-testnet.stellar.org/transactions/55f18f32...", MUTED),
        ("", FG),
        ("  successful   true", GREEN),
        ("  from         GBJELGRG...GBJZC  (agent hot wallet)", FG),
        ("  to           GCUGDHXN...R4UTFK  (merchant)", FG),
        ("  amount       0.5000000 XLM", FG),
        ("  fee charged  100 stroops", FG),
    ], "Horizon confirms payer, recipient, amount and fee - no trust in our server needed."),
    (5, "Three outcomes, one budget", [
        ("buy <= cap    ord-my2nrwyx-88e016fb  delivered  0.5 XLM", GREEN),
        ("quote > cap   ord-my2nrww2-23d8ebdc  denied     no payment", RED),
        ("needs human   ord-my2nua0c-59491fa1  delivered  0.5 XLM", AMBER),
        ("", FG),
        ("Policy is enforced by the server before payment;", MUTED),
        ("Stellar settles. Testnet only - no real funds.", MUTED),
    ], "Bought, denied, approved - every outcome explained in the log."),
    (5, "Allowance402", [
        ("Give AI agents a spending budget on Stellar.", ACCENT),
        ("", FG),
        ("Every decision is logged; settled payments link to a", FG),
        ("transaction, and rejected requests show why no", FG),
        ("payment was made.", FG),
    ], "Every spend explained. Every payment verifiable."),
    (5, "Allowance402 - Stellar Hacks: Full Orbit", [
        ("github.com/yinjiangchong/allowance402", ACCENT),
        ("docs/judge.md - orders, hashes, reproduction steps", FG),
        ("", FG),
        ("107 Node + 17 Python tests. Clean-checkout verified.", GREEN),
        ("User validation: not yet - plan in the repo.", MUTED),
    ], "Allowance402: the budget stays with the human."),
]


def wrap_caption(draw, text, font, max_width):
    words, lines, cur = text.split(), [], ""
    for w in words:
        trial = f"{cur} {w}".strip()
        if draw.textlength(trial, font=font) <= max_width:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def render(idx, title, lines, caption, path):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.text((48, 36), title, font=ImageFont.truetype(SANS_BOLD, 34), fill=ACCENT)
    d.line([(48, 92), (W - 48, 92)], fill=(48, 54, 61), width=2)
    body = ImageFont.truetype(FONT, 25)
    y = 130
    for text, color in lines:
        d.text((48, y), text, font=body, fill=color)
        y += 42
    # caption bar
    cap_font = ImageFont.truetype(SANS_BOLD, 30)
    cap_lines = wrap_caption(d, caption, cap_font, W - 160)
    bar_h = 34 + 40 * len(cap_lines)
    d.rectangle([(0, H - bar_h), (W, H)], fill=(1, 4, 9))
    cy = H - bar_h + 16
    for line in cap_lines:
        tw = d.textlength(line, font=cap_font)
        d.text(((W - tw) / 2, cy), line, font=cap_font, fill=(255, 255, 255))
        cy += 40
    img.save(path)


def main():
    out = Path(__file__).resolve().parent.parent / "docs" / "demo.mp4"
    total = sum(f[0] for f in FRAMES)
    assert total == 90, total
    with tempfile.TemporaryDirectory() as tmp:
        concat = []
        for i, (dur, title, lines, caption) in enumerate(FRAMES):
            frame = Path(tmp) / f"f{i:02d}.png"
            render(i, title, lines, caption, frame)
            concat.append(f"file '{frame}'\nduration {dur}")
        concat.append(f"file '{Path(tmp) / f'f{len(FRAMES)-1:02d}.png'}'")
        list_file = Path(tmp) / "concat.txt"
        list_file.write_text("\n".join(concat))
        subprocess.run([
            "ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(list_file),
            "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-crf", "20",
            "-t", str(total),
            "-movflags", "+faststart", str(out),
        ], check=True, capture_output=True)
    print(f"wrote {out} ({out.stat().st_size} bytes, {total}s)")


if __name__ == "__main__":
    main()
