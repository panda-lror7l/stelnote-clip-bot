from itertools import combinations


def solve(keys, edges):
    """승격할 모든 쌍의 정수 시차가 서로 맞는지 확인한다."""
    matrix = {k: {k: 0} for k in keys}
    for edge in edges:
        u, v = edge["left"], edge["right"]
        if edge["residual"] is not None:
            matrix[u][v] = edge["residual"]
            matrix[v][u] = -edge["residual"]
    cycles = []
    for a, b, c in combinations(keys, 3):
        if b in matrix[a] and c in matrix[b] and a in matrix[c]:
            error = matrix[a][b] + matrix[b][c] + matrix[c][a]
            if error:
                cycles.append({"keys": [a, b, c], "error": error})
    for size in range(len(keys), 1, -1):
        choices = []
        for group in combinations(keys, size):
            root = group[0]
            if all(i in matrix[root] for i in group) and all(
                matrix[u].get(v) == matrix[root][v] - matrix[root][u]
                for u, v in combinations(group, 2)
            ):
                choices.append(group)
        if choices:
            if len(choices) != 1 or (cycles and size < 3):
                return [], matrix, cycles, "cycle_conflict" if cycles else "ambiguous_group"
            keep = choices[0]
            # 다른 측정과 모순되는 단독 쌍은 승격하지 않는다.
            if (
                size == 2
                and len(keys) > 2
                and any(
                    r in {"lag_conflict", "feature_disagreement"}
                    for e in edges
                    for r in e["reasons"]
                )
            ):
                return [], matrix, cycles, "ambiguous_group"
            return list(keep), matrix, cycles, None
    return [], matrix, cycles, "no_consensus" if len(keys) >= 2 else "insufficient_views"


def anchors(keep, matrix, nodes, fixed=None):
    # 보정된 기준점과 연결용 단일 영상의 앵커는 고정한다.
    if not keep:
        return {}
    base = keep[0]
    raw = {k: nodes[k]["anchor"] + matrix[base][k] for k in keep}
    if fixed and fixed[0] in keep:
        shift = fixed[1] - raw[fixed[0]]
    else:
        # 기존 시작점의 최솟값을 유지한다.
        shift = min(
            min(nodes[k]["anchor"] for k in keep) - min(raw.values()),
            min(nodes[k]["duration"] - 1 - raw[k] for k in keep),
        )
    final = {k: t + shift for k, t in raw.items()}
    if any(not 0 <= t < nodes[k]["duration"] for k, t in final.items()):
        return {}
    return final
