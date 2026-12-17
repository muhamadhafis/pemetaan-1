FROM docker.io/library/eclipse-temurin:21-jre-noble

ARG PHOTON_VERSION=1.3.0

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl zstd \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /photon

RUN curl -fsSL "https://github.com/komoot/photon/releases/download/${PHOTON_VERSION}/photon-${PHOTON_VERSION}.jar" \
      -o /photon/photon.jar \
    && chmod 644 /photon/photon.jar

COPY entrypoint.sh /photon/entrypoint.sh
RUN chmod 755 /photon/entrypoint.sh

EXPOSE 2322

ENTRYPOINT ["/photon/entrypoint.sh"]
