import java.math.BigInteger;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;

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
                int resultId = xmlHelper.findXmlResult(db, instanceId);
                BigInteger doubled;
                // Keep the run lock on db and publish the demo steps in independent transactions.
                // Keep each demo step visible long enough for the client to poll it.
                try (Connection progressDb = DatabaseHelper.connect()) {
                    DatabaseHelper.publishProgress(progressDb, resultId, 25, "This might take a while...");
                    Thread.sleep(5000);
                    
                    //Gemcktes Zwischenergebnis
                    int[] values = xmlHelper.getRequestXMLValues(requestXml);
                    doubled = new BigInteger(String.valueOf(doubleValue(values)));
                    String intermediateResult =  "Zwischenwert: "+ String.valueOf(values[0] + values[1]);
                    DatabaseHelper.publishProgress(progressDb, resultId, 50, intermediateResult);
                    Thread.sleep(5000);

                    //Weiteres gemocktes Zwischenergebnis
                    DatabaseHelper.publishProgress(progressDb, resultId, 75, "3/4 fertig!");
                    Thread.sleep(5000);
                }
                // Finales Ergebnis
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


    private static int doubleValue(int[] values) throws Exception {
        return values[0]*2 + values[1];
    }
}