FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY src/ src/
COPY config/ config/
COPY tools/ tools/
ENV PYTHONPATH=/app/src PYTHONUNBUFFERED=1
ENTRYPOINT ["uv", "run", "--no-sync", "python", "-m"]
