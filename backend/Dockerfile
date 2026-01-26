FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

RUN python -m venv /opt/sticker-convert && \
    /opt/sticker-convert/bin/pip install --no-cache-dir sticker-convert==2.18.2.0

COPY . ./

EXPOSE 8000

ENV PYTHONUNBUFFERED=1
ENV STICKER_CONVERT_BIN=/opt/sticker-convert/bin/sticker-convert

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
