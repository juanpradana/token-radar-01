
import subprocess, os, sys, pathlib, time, json

REPO = pathlib.Path(r"D:\Hermes\makefun\token-radar-entry")
ENV = dict(os.environ)
ENV["ANTHROPIC_AUTH_TOKEN"] = "sk-2f04a3152a9b10ee-578u12-ec96e669"
ENV["ANTHROPIC_BASE_URL"] = "http://192.168.10.103:20128/v1"
ENV["ANTHROPIC_MODEL"] = "combo-judge"
ENV["ANTHROPIC_SMALL_FAST_MODEL"] = "combo-judge"

TASKS = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
for idx, t in enumerate(TASKS):
    print(f"=== task {idx+1}/{len(TASKS)}: {t['name']} ===", flush=True)
    t0 = time.time()
    r = subprocess.run(
        ["claude", "-p", t["prompt"], "--max-turns", str(t.get("turns", 24)),
         "--allowedTools", "Read,Write,Edit,Bash"],
        cwd=str(REPO), capture_output=True, text=True, timeout=t.get("timeout", 900), env=ENV,
        stdin=subprocess.DEVNULL,
    )
    print("rc", r.returncode, "secs", round(time.time()-t0), flush=True)
    print("OUT:", r.stdout[-1200:], flush=True)
    print("ERR:", r.stderr[-400:], flush=True)
    G = ["git", "-C", str(REPO), "-c", "user.name=makefun", "-c", "user.email=e@m.local"]
    subprocess.run(G + ["add", "-A"], capture_output=True, text=True)
    c = subprocess.run(G + ["commit", "-m", t["commit"]], capture_output=True, text=True)
    print("COMMIT:", (c.stdout or c.stderr).strip()[:300], flush=True)
print("ALL DONE", flush=True)
