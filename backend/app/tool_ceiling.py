"""Central item overrides group default, never local safeguards."""


def rule(policy, group, name, write):
    item = policy.get(group + "." + name.removeprefix("arena__"))
    mode = item or policy.get(group)
    if mode == "disabled" or (mode == "read" and write):
        return "disabled"
    if mode == "ask" and (write or item):
        return "ask"
    return "allow"
