# __ID__-api. Owner: the __NAME__ demo. Standard library only, so the image needs no packages.
FROM python:3.12-alpine
WORKDIR /app
COPY services/api/ ./
ENV PYTHONUNBUFFERED=1 PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --retries=12 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/__ID__/api/v1/health" || exit 1
CMD ["python", "app.py"]
