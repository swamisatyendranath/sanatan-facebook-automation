FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    MPLBACKEND=Agg \
    ACESTEP_API_HOST=0.0.0.0 \
    ACESTEP_API_PORT=8001 \
    ACESTEP_INIT_LLM=auto \
    ACESTEP_LM_MODEL_PATH=acestep-5Hz-lm-0.6B \
    ACESTEP_CONFIG_PATH=acestep-v15-turbo

RUN apt-get update && apt-get install -y --no-install-recommends \
    git curl ca-certificates ffmpeg python3 python3-venv python3-pip \
    build-essential libsndfile1 && \
    rm -rf /var/lib/apt/lists/*

RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH="/root/.local/bin:$PATH"

WORKDIR /opt
RUN git clone --depth 1 https://github.com/ACE-Music/ACE-Step-1.5.git /opt/ACE-Step-1.5
WORKDIR /opt/ACE-Step-1.5
RUN uv sync

EXPOSE 8001
CMD ["uv", "run", "acestep-api"]
