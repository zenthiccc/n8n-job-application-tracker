#!/usr/bin/env python3
"""Build workflows/api-key/jrtGmailRepliesApi1.json: the reply workflow with n8n's own AI nodes and an API key.

  build_api_workflow.py            write the file
  build_api_workflow.py --check    exit 1 if the file is out of date

Generated from the live workflow and the bridge's prompt and schema, so both versions sort mail the same way. Run
it after changing any of those. The bridge-only nodes are left out: this version needs no program on the host.
"""
import copy
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import classify_bridge as bridge  # noqa: E402

SOURCE = bridge.ROOT / "workflows" / "jrtGmailReplies1.json"
TARGET = bridge.ROOT / "workflows" / "api-key" / "jrtGmailRepliesApi1.json"
MODEL = "claude-opus-5-6"
BRIDGE_ONLY = ("Get local applications", "File reply (bridge)")
LOCAL_LIST = "parse($('Get local applications').all().map((i) => i.json))"  # in Match application's code
CLASSIFY, NEW, UNWRAP = "Classify (bridge)", "Classify (AI node)", "Unwrap answer"


def expression(field):
    """An n8n expression for one email field, fenced like bridge.fence(): the email can't close its data block."""
    return "{{ String($json." + field + " ?? '').replace(/<(\\/?)(email)\\b/gi, '\u2039$1$2') }}"


def build():
    wf = json.loads(SOURCE.read_text())
    old = next(n for n in wf["nodes"] if n["name"] == CLASSIFY)
    x, y = old["position"]
    prompt = bridge.PROMPT.format(sender=expression("from"), reply_to=expression("reply_to"),
                                  subject=expression("subject"), body=expression("body"))
    ai = "@n8n/n8n-nodes-langchain."
    chain = {"parameters": {"promptType": "define", "text": "=" + prompt, "hasOutputParser": True, "batching": {}},
             "id": old["id"], "name": NEW, "type": ai + "chainLlm", "typeVersion": 1.9, "position": [x, y],
             "onError": "continueRegularOutput", "notes": old["notes"]}
    model = {"parameters": {"model": {"__rl": True, "mode": "id", "value": MODEL},
                            "options": {"thinkingMode": "adaptive", "effort": "low", "maxTokensToSample": 4096}},
             "id": "6c1d8f20-4e63-4c8b-8a20-000000000001", "name": "Anthropic Chat Model", "type": ai + "lmChatAnthropic",
             "typeVersion": 1.6, "position": [x - 40, y + 220],
             "notes": "Add your Anthropic credential here, or swap in any other chat model node."}
    parser = {"parameters": {"schemaType": "manual", "inputSchema": json.dumps(bridge.SCHEMA, indent=2)},
              "id": "6c1d8f20-4e63-4c8b-8a20-000000000002", "name": "Category schema", "type": ai + "outputParserStructured",
              "typeVersion": 1.3, "position": [x + 140, y + 220]}
    # The parser returns {output: {category, ...}}; the nodes after it expect the bridge's flat {category, ...}.
    unwrap = {"parameters": {"jsCode": "return $input.all().map((item, i) => ({ json: item.json.output ?? item.json, pairedItem: i }));\n"},
              "id": "6c1d8f20-4e63-4c8b-8a20-000000000003", "name": UNWRAP, "type": "n8n-nodes-base.code", "typeVersion": 2,
              "position": [x + 340, y]}
    for n in wf["nodes"]:
        if n["position"][0] > x:
            n["position"][0] += 340  # room for the AI nodes
    wf["nodes"] = [chain if n["name"] == CLASSIFY else n for n in wf["nodes"] if n["name"] not in BRIDGE_ONLY] + [model, parser, unwrap]

    match = next(n for n in wf["nodes"] if n["name"] == "Match application")["parameters"]
    if match["jsCode"].count(LOCAL_LIST) != 1:
        sys.exit("Match application no longer reads the local list as expected: update LOCAL_LIST")
    match["jsCode"] = match["jsCode"].replace(LOCAL_LIST, "[]")

    links = copy.deepcopy(wf["connections"])
    after = {name: links.pop(name, {}).get("main", [[]])[0] for name in BRIDGE_ONLY}
    links[UNWRAP] = links.pop(CLASSIFY)
    for out in links.values():
        for i, branch in enumerate(out["main"]):  # a removed node hands its place to whatever followed it
            out["main"][i] = [t for link in branch for t in after.get(link["node"], [link])]
            for t in out["main"][i]:
                t["node"] = NEW if t["node"] == CLASSIFY else t["node"]
    links[NEW] = {"main": [[{"node": UNWRAP, "type": "main", "index": 0}]]}
    links[model["name"]] = {"ai_languageModel": [[{"node": NEW, "type": "ai_languageModel", "index": 0}]]}
    links[parser["name"]] = {"ai_outputParser": [[{"node": NEW, "type": "ai_outputParser", "index": 0}]]}
    wf.update(id="jrtGmailRepliesApi1", name=wf["name"] + " (API key)", connections=links)
    return json.dumps(wf, indent=2, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    text = build()
    if "--check" in sys.argv:
        sys.exit(0 if TARGET.exists() and TARGET.read_text() == text else f"{TARGET.name} is out of date: run {Path(__file__).name}")
    TARGET.parent.mkdir(exist_ok=True)
    TARGET.write_text(text)
    print(f"wrote {TARGET.relative_to(bridge.ROOT)}")
