import java.io.StringReader;
import java.math.BigInteger;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.xpath.XPathFactory;
import org.xml.sax.InputSource;

class TestJava {
    public static void main(String[] args) throws Exception {
        Map<String, String> arguments = new HashMap<>();
        for (String arg : args) {
            int separator = arg.indexOf('=');
            if (separator < 1) {
                throw new IllegalArgumentException("Expected a CRC argument in -name=value form");
            }
            arguments.put(arg.substring(0, separator), arg.substring(separator + 1));
        }

        String domain = arguments.get("-domain_id");
        String project = arguments.get("-project_id");
        String user = arguments.get("-user_id");
        int instanceId = Integer.parseInt(arguments.get("-instance_id"));

        if (!EnvironmentHelper.environment("I2B2_PLUGIN_DOMAIN").equals(domain)
                || !EnvironmentHelper.environment("I2B2_PLUGIN_PROJECT").equals(project)) {
            throw new IllegalArgumentException("Unexpected CRC domain or project");
        }

        try (Connection db = DatabaseHelper.connect()) {
            db.setAutoCommit(false);
            try {
                String requestXml = DatabaseHelper.loadRequest(db, instanceId, project, user);
                int resultId = findXmlResult(db, instanceId);
                BigInteger doubled;
                // Keep the run lock on db and publish the demo steps in independent transactions.
                // Keep each demo step visible long enough for the client to poll it.
                try (Connection progressDb = DatabaseHelper.connect()) {
                    DatabaseHelper.publishProgress(progressDb, resultId, 25, "This might take a while...");
                    Thread.sleep(5000);

                    doubled = doubleValue(requestXml);
                    DatabaseHelper.publishProgress(progressDb, resultId, 50, "50% yeahhh!");
                    Thread.sleep(5000);

                    DatabaseHelper.publishProgress(progressDb, resultId, 75, "3/4 fertig!");
                    Thread.sleep(5000);
                }
                DatabaseHelper.storeResult(db, instanceId, resultId, doubled);
                db.commit();
            } catch (Exception failure) {
                try {
                    db.rollback();
                } catch (SQLException rollbackFailure) {
                    failure.addSuppressed(rollbackFailure);
                }
                throw failure;
            }
        }
    }


    private static BigInteger doubleValue(String requestXml) throws Exception {
        var factory = DocumentBuilderFactory.newNSInstance();
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        var document = factory.newDocumentBuilder().parse(new InputSource(new StringReader(requestXml)));
        String value = XPathFactory.newInstance().newXPath().evaluate(
                "/*[local-name()='analysis_definition']"
                        + "/*[local-name()='crc_analysis_input_param']"
                        + "/*[local-name()='param' and @column='value']",
                document).strip();
        if (value.isEmpty()) {
            throw new IllegalArgumentException("Missing analysis parameter value");
        }
        return new BigInteger(value).multiply(BigInteger.TWO);
    }

    private static int findXmlResult(Connection db, int instanceId) throws SQLException {
        try (var statement = db.prepareStatement("""
                SELECT ri.result_instance_id, rt.name
                FROM qt_query_result_instance ri
                JOIN qt_query_result_type rt ON rt.result_type_id = ri.result_type_id
                WHERE ri.query_instance_id = ?
                """)) {
            statement.setInt(1, instanceId);
            try (var rows = statement.executeQuery()) {
                if (!rows.next() || !"XML".equals(rows.getString("name"))) {
                    throw new IllegalStateException("Expected exactly one XML result");
                }
                int id = rows.getInt("result_instance_id");
                if (rows.next()) {
                    throw new IllegalStateException("Expected exactly one XML result");
                }
                return id;
            }
        }
    }

}