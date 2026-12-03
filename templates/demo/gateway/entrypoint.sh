#!/bin/sh
# The gateway of a __NAME__ environment (nginx). Owner: the __NAME__ demo.
# It writes the nginx configuration from the environment, then starts nginx:
#   API_MODE=services (default)  /__ID__/api -> __ID__-api
#   API_MODE=virtual             /__ID__/api -> API_VIRTUAL_URL (a BlazeMeter virtual service: an HTTPS endpoint
#                                without the API path)
# Every answer has X-Correlation-Id: the one of the request, else a new one. GET /healthz is the gateway itself.
set -eu

if [ "${API_MODE:-services}" = "virtual" ]; then
  url="${API_VIRTUAL_URL:-}"
  if [ -z "$url" ]; then
    echo "API_MODE=virtual needs API_VIRTUAL_URL." >&2
    exit 1
  fi
  upstream="${url%/}"
  host_header=$(printf '%s' "$upstream" | sed -E 's#^https?://([^/:]+).*#\1#')
else
  upstream="http://__ID__-api:8080"
  host_header='$host'
fi

cat > /etc/nginx/conf.d/default.conf <<CONF
map \$http_x_correlation_id \$cid {
  ""      \$request_id;
  default \$http_x_correlation_id;
}

server {
  listen 8000;
  client_max_body_size 1m;

  location = /healthz {
    access_log off;
    default_type text/plain;
    return 200 "ok\n";
  }

  location /__ID__/api {
    proxy_pass $upstream;
    proxy_set_header Host $host_header;
    proxy_set_header X-Correlation-Id \$cid;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_ssl_server_name on;
    proxy_connect_timeout 10s;
    proxy_read_timeout 30s;
  }

  location / {
    default_type application/problem+json;
    return 404 '{"title":"Not Found","status":404}';
  }
}
CONF

exec nginx -g 'daemon off;'
