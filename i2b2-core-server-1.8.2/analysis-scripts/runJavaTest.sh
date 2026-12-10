#!/bin/sh
set -eu

jdbc_driver="../edu.harvard.i2b2.server-common/lib/jdbc/postgresql-42.7.8.jar"
classes_dir="$(mktemp -d)"
trap 'rm -rf "$classes_dir"' EXIT

/usr/bin/javac -cp "$jdbc_driver" -d "$classes_dir" \
    testJava.java \
    helperJava/databaseHelper.java \
    helperJava/xmlHelper.java \
    helperJava/environementHelper.java

/usr/bin/java -cp "$classes_dir:$jdbc_driver" TestJava "$@"