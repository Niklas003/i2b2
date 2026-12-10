import java.math.BigInteger;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.Properties;

class DatabaseHelper {

    public static Connection connect() throws SQLException {
        var properties = new Properties();
        properties.setProperty("user", EnvironmentHelper.environment("DS_CRC_USER"));
        properties.setProperty("password", EnvironmentHelper.environment("DS_CRC_PASS"));
        properties.setProperty("currentSchema", EnvironmentHelper.environment("DS_CRC_SCHEMA"));
        String url = "jdbc:postgresql://%s:%s/%s".formatted(
                EnvironmentHelper.environment("DS_CRC_IP"),
                EnvironmentHelper.environment("DS_CRC_PORT"),
                EnvironmentHelper.environment("DS_CRC_DB"));
        return DriverManager.getConnection(url, properties);
    }

    public static String loadRequest(Connection db, int instanceId, String project, String user)
            throws SQLException {
        try (var statement = db.prepareStatement("""
                SELECT qm.request_xml
                FROM qt_query_instance qi
                JOIN qt_query_master qm ON qm.query_master_id = qi.query_master_id
                WHERE qi.query_instance_id = ?
                  AND qm.group_id = ?
                  AND qm.user_id = ?
                  AND qm.master_type_cd = 'JAVA_TEST'
                FOR UPDATE OF qi
                """)) {
            statement.setInt(1, instanceId);
            statement.setString(2, project);
            statement.setString(3, user);
            try (var rows = statement.executeQuery()) {
                if (!rows.next()) {
                    throw new IllegalStateException("No JAVA_TEST request for instance " + instanceId);
                }
                return rows.getString("request_xml");
            }
        }
    }

    public static void publishProgress(Connection db, int resultId, int percent, String currentValue)
            throws SQLException {
        // This connection uses JDBC's default auto-commit.
        //At the message propertie we build a JSON object. That means we can easily extdend it and give it customized data
        try (var statement = db.prepareStatement("""
                UPDATE qt_query_result_instance
                SET message = json_build_object('percent', ?, 'current', ?)::text,  
                    status_type_id = (SELECT status_type_id FROM qt_query_status_type
                                      WHERE name = 'PROCESSING')
                WHERE result_instance_id = ?
                  AND status_type_id IN (SELECT status_type_id FROM qt_query_status_type
                                         WHERE name IN ('QUEUED', 'PROCESSING'))
                """)) {
            statement.setInt(1, percent);
            statement.setString(2, currentValue);
            statement.setInt(3, resultId);
            statement.executeUpdate();
        }
    }

    public static void storeResult(Connection db, int instanceId, int resultId, BigInteger value)
            throws SQLException {
        String xml = """
                <r:i2b2_result_envelope xmlns:r='http://www.i2b2.org/xsd/hive/msg/result/1.1/'>
                    <header><version>1.1</version><type>XML</type></header>
                    <body>
                        <r:result name="JAVA_TEST">
                            <data column="doubled_value" type="int">%s</data>
                        </r:result>
                    </body>
                </r:i2b2_result_envelope>
                """.formatted(value);

        int completed;
        try (var statement = db.prepareStatement(
                "SELECT status_type_id FROM qt_query_status_type WHERE name = 'COMPLETED'");
                var rows = statement.executeQuery()) {
            if (!rows.next()) {
                throw new IllegalStateException("Missing CRC status COMPLETED");
            }
            completed = rows.getInt("status_type_id");
        }

        try (var statement = db.prepareStatement(
                "DELETE FROM qt_xml_result WHERE result_instance_id = ?")) {
            statement.setInt(1, resultId);
            statement.executeUpdate();
        }
        try (var statement = db.prepareStatement("""
                INSERT INTO qt_xml_result (xml_result_id, result_instance_id, xml_value)
                VALUES (nextval('qt_xml_result_xml_result_id_seq'), ?, ?)
                """)) {
            statement.setInt(1, resultId);
            statement.setString(2, xml);
            statement.executeUpdate();
        }
        try (var statement = db.prepareStatement("""
                UPDATE qt_query_result_instance
                SET status_type_id = ?, end_date = CURRENT_TIMESTAMP, set_size = 1,
                    message = '{"percent":100}'
                WHERE result_instance_id = ?
                """)) {
            statement.setInt(1, completed);
            statement.setInt(2, resultId);
            statement.executeUpdate();
        }
        try (var statement = db.prepareStatement("""
                UPDATE qt_query_instance
                SET status_type_id = ?, end_date = CURRENT_TIMESTAMP
                WHERE query_instance_id = ?
                """)) {
            statement.setInt(1, completed);
            statement.setInt(2, instanceId);
            statement.executeUpdate();
        }
    }
}