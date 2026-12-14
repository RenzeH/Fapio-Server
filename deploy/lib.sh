# 給這個資料夾的其他程式共用，不用單獨執行。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

say() { printf '\n%s\n' "$*"; }
die() { printf '\n停下來了：%s\n' "$*" >&2; exit 1; }

# launchd 的 PATH 很短，找不到 docker
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin"

need_docker() {
  command -v docker >/dev/null || die "找不到 Docker。請先安裝 Docker Desktop 並打開一次。"
  docker info >/dev/null 2>&1 || die "Docker 沒有在跑。Mac 請打開 Docker Desktop，等右上角的鯨魚圖示不再動，再執行一次。"
}
need_env() { [ -f .env ] || die "還沒安裝。Mac 請先執行 bash mac/install.sh；Linux 請先把 .env.example 複製成 .env 並填好。"; }

# 憑證與備份放哪裡
data_dir() { local d; d=$(env_get FAPIO_DATA); echo "${d:-/srv/fapio}"; }
psql_as() { docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -qAt -U "$1" -d "$2"; }
has_db() { [ "$(psql_as "$(db_user)" postgres <<<"select 1 from pg_database where datname='$1'")" = 1 ]; }
db_user() { local u; u=$(env_get POSTGRES_USER); echo "${u:-fapio}"; }
db_name() { local n; n=$(env_get POSTGRES_DB); echo "${n:-fapio}"; }
# 用最高權限進 Turnkey 的容器處理檔案（平常它是用一般身分跑）
in_turnkey() { docker compose run --rm -T --no-deps --user root --entrypoint bash turnkey -c "$1"; }
has_turnkey() { in_turnkey 'test -f /opt/turnkey/run_cmd.sh' </dev/null 2>/dev/null; }

# 從 .env 讀一個值（只用在程式自己產生、沒有特殊字元的欄位）
env_get() { sed -n "s/^$1=//p" .env | head -1 | sed "s/^'\(.*\)'\$/\1/"; }

wait_healthy() {
  local i
  for i in $(seq 60); do
    if curl -fsS -m 3 http://127.0.0.1:3010/health 2>/dev/null; then echo; return 0; fi
    sleep 2
  done
  docker compose logs --tail 20 api >&2
  die "伺服器兩分鐘內沒有起來，上面是它最後說的話。"
}
