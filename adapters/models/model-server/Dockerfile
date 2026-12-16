ARG PYTHON_IMAGE
FROM ${PYTHON_IMAGE}
WORKDIR /opt/berry-model-server
COPY service/ ./
RUN python -m pip install --no-cache-dir torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu \
    && python -m pip install --no-cache-dir -r requirements.txt
COPY --from=models / /models/
ENV INFERENCE_HOST=0.0.0.0 INFERENCE_PORT=8000
CMD ["python", "server.py"]
