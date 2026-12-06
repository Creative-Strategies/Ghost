#!/usr/bin/env bash
set -euo pipefail
image=${1:?Pass a locally built Ghost image}
db_image=$(awk '/image: mysql:/{print $2;exit}' compose.dev.yaml)
docker image inspect --format 'Image size {{.Size}} bytes' "$image"
network="ghost-check-$$"
app="$network-app"
db="$network-db"
cleanup() {
    docker rm -fv "$app" "$db" >/dev/null 2>&1 || true
    docker network rm "$network" >/dev/null 2>&1 || true
}
docker network create --internal "$network" >/dev/null
trap cleanup EXIT
export MYSQL_PASSWORD=$(openssl rand -hex 24)
export database__connection__password="$MYSQL_PASSWORD"
docker run -d --name "$db" --network "$network" --network-alias db \
    --tmpfs /var/lib/mysql:rw,size=1g -e MYSQL_RANDOM_ROOT_PASSWORD=yes \
    -e MYSQL_DATABASE=ghostcheck -e MYSQL_USER=ghostcheck -e MYSQL_PASSWORD "$db_image"
for attempt in {1..90}; do
    if docker exec "$db" sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u ghostcheck -h 127.0.0.1 -e "SELECT 1" ghostcheck' >/dev/null 2>&1; then break; fi
    if [[ $attempt == 90 ]]; then echo "MySQL did not start"; exit 1; fi
    sleep 2
done
docker run -d --name "$app" --network "$network" \
    -e url=http://localhost:2368 -e server__host=0.0.0.0 -e server__port=2368 \
    -e database__client=mysql -e database__connection__host=db \
    -e database__connection__user=ghostcheck -e database__connection__database=ghostcheck \
    -e database__connection__password -e 'logging__transports=["stdout"]' "$image"
check() {
    local start=$SECONDS
    for attempt in {1..150}; do
        if [[ $(docker inspect -f '{{.State.Running}}' "$app") != true ]]; then break; fi
        if [[ $(docker exec "$app" curl -s --max-time 3 -H 'Host: healthcheck.railway.app' -o /dev/null -w '%{http_code}' http://127.0.0.1:2368/health/ready || true) == 200 ]]; then
            for path in /ghost/ /ghost/api/admin/site/; do
                test "$(docker exec "$app" curl -s --max-time 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:2368$path")" = 200
            done
            docker exec "$app" sh -c 'curl -fsS http://127.0.0.1:2368/ghost/ | grep -qi "<script"'
            echo "Readiness, admin and site metadata passed after $((SECONDS - start)) seconds of polling"
            docker stats --no-stream --format 'Memory {{.MemUsage}}' "$app"
            return
        fi
        sleep 2
    done
    docker logs --tail 30 "$app"
    return 1
}
check
docker restart "$app"
check
