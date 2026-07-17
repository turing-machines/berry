# The self-host image: the machine, its window, and nothing else. The
# archive is the ONE thing worth a volume — mount /data and set STORE
# to keep the trajectory across container lives (CANON §8/§10: the
# journal IS the machine's life; the container is disposable).
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY core ./core
COPY adapters ./adapters
COPY machine ./machine
# the boot volume — the machine's shipped texts as record files; bind
# your own folder over /app/boot to reshape what the machine wakes holding
COPY boot ./boot
COPY actors ./actors
COPY sdk ./sdk
COPY cmd ./cmd
COPY docs ./docs
ENV STORE=/data/archive.jsonl
VOLUME /data
# node is the entry; the door is the CMD — compose picks cmd/serve.js,
# a bare `docker run` gets the one-shot machine
ENTRYPOINT ["node"]
CMD ["cmd/index.ts"]
