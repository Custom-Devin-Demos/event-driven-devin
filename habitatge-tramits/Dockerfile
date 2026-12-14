FROM maven:3.9.9-eclipse-temurin-17 AS build
WORKDIR /src
COPY maven-settings.xml /root/.m2/settings.xml
COPY pom.xml .
RUN mvn -q -B dependency:go-offline
COPY src ./src
RUN mvn -q -B package -DskipTests

FROM eclipse-temurin:17-jre
WORKDIR /app
COPY --from=build /src/target/habitatge-tramits.jar app.jar
ENV JAVA_OPTS="-Xms64m -Xmx160m -XX:+UseSerialGC"
EXPOSE 8081
CMD ["sh", "-c", "exec java $JAVA_OPTS -jar app.jar"]
