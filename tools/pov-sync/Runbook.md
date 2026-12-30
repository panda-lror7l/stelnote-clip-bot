# 다른시점 보정 운영표

**1. 도구 PR**　저장소 루트에서 별도 브랜치를 연다. ZIP 안내대로 01과 02를 적용한다. 전체 저장소에서 Node 의존성을 설치하고 아래 검사를 통과한 뒤 도구와 테스트만 먼저 병합한다. 이후 작업은 새 데이터 브랜치에서 진행한다.

```bash
node --test tests/pov.test.mjs tools/pov-sync/tests/pov-data.test.mjs
cd tools/pov-sync
python -m pip install -r requirements-dev.txt -r requirements-modal.txt
python -m pytest -q
python modal_sync_pov.py --plan
```

**2. 비용과 범위**　FFmpeg가 설치된 비공개 Linux 작업공간에서 Bash를 사용한다. Modal 사용량과 남은 예산을 확인한다. `OTHER_USD`에는 이 폴더 이외의 당월 사용액을 넣는다. SDK 환경변수는 비밀 저장소에서 불러온다. 전체와 분할 중 한 방식을 선택한다.

```bash
E=../../src/data/pov-events.js
D=outputs/full
read -rp '다른 작업의 당월 사용액(달러) ' OTHER_USD
batch_run() {
  python modal_sync_pov.py --events "$E" --execute --preset balanced-2x12 \
    --max-estimated-usd 1 --month-used-usd "${OTHER_USD:?}" "$@"
}
batch_run --output-dir "$D"
```

전체 기본 범위는 현재 190건이다. 분할하려면 위 마지막 줄 대신 아래를 사용한다. 두 번째 폴더를 시작하기 전 첫 폴더의 사용액도 반영한다.

```bash
batch_run --offset 0 --limit 10 --output-dir outputs/a
read -rp '첫 배치 포함 당월 사용액(달러) ' OTHER_USD
batch_run --offset 10 --limit 180 --output-dir outputs/b
D=merged
python merge_batches.py --events "$E" --output-dir "$D" outputs/a outputs/b
```

**3. 중단·재개**　Ctrl+C 후 출력 폴더 전체를 유지한다. 종료 코드 2는 예산 중단이다. 대시보드와 `summary.json`의 `budget`을 확인한다. 같은 명령과 폴더로 재개한다. 실패만 다시 보려면 기존 배치 명령 끝에 `--retry-failed 1`을 붙인다. 다음 회차는 2다. 분할한 경우 해당 폴더를 재실행하고 다시 병합한다.

**4. 검증·적용**　`Report.md`에서 미완료 0건, 승격·보류 사유, 큰 이동과 낮은 표 수를 확인한다. 검증과 미리보기가 성공하고 실제 장면을 확인한 뒤에만 쓰기 명령을 실행한다.

```bash
args=(--events "$E" --result "$D/pov-sync-result.json" --patch "$D/pov-events.patch.json")
python validate_patch.py "${args[@]}" && python apply_pov_patch.py "${args[@]}"
```

```bash
python apply_pov_patch.py "${args[@]}" --apply > "$D/apply.json"
cat "$D/apply.json"
git diff -- "$E"
(cd ../.. && node --test tests/pov.test.mjs tools/pov-sync/tests/pov-data.test.mjs)
```

**5. 복원**　변경이 있었다면 `apply.json`의 백업명으로 미리본다. 복원이 필요할 때만 마지막 줄을 실행한다. 현재본이 달라졌다면 강제 덮어쓰지 않는다.

```bash
B=$(python -c 'import json,sys; print(json.load(open(sys.argv[1]))["backup"])' "$D/apply.json")
python apply_pov_patch.py "${args[@]}" --rollback "$(dirname "$E")/$B"
python apply_pov_patch.py "${args[@]}" --rollback "$(dirname "$E")/$B" --apply
```

데이터 PR에는 검토한 `src/data/pov-events.js`만 올린다. 백업·체크포인트·로그는 공개하지 않는다.
