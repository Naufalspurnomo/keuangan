from pathlib import Path


WORKFLOWS = Path(__file__).parents[1] / ".github" / "workflows"
PINS = {
    "actions/checkout": "3d3c42e5aac5ba805825da76410c181273ba90b1",
    "actions/setup-node": "8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
    "actions/setup-python": "6d4fd22b20465ccc0f7354476588e8df7c9ca0e0",
    "actions/upload-artifact": "cf430e030ddbb5b0abf93d22962f4752f3646cd9",
    "actions/github-script": "3a2844b7e9c422d3c10d287c895573f7108da1b3",
}
LEGACY = (
    "11d5960a326750d5838078e36cf38b85af677262",
    "49933ea5288caeca8642d1e84afbd3f7d6820020",
    "a26af69be951a213d495a4c3e4e4022e16d87065",
    "actions/upload-artifact@v4",
    "f28e40c7f34bde8b3046d885e986cb6290c5673b",
)


def test_first_party_javascript_actions_use_immutable_node24_pins() -> None:
    corpus = "\n".join(path.read_text(encoding="utf-8") for path in WORKFLOWS.glob("*.yml"))

    for action, revision in PINS.items():
        assert f"{action}@{revision}" in corpus
        for line in corpus.splitlines():
            if f"{action}@" in line:
                assert f"{action}@{revision}" in line

    for legacy in LEGACY:
        assert legacy not in corpus
