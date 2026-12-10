import java.io.StringReader;
import java.sql.Connection;
import java.sql.SQLException;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.xpath.XPathFactory;

import org.xml.sax.InputSource;
// Helper Class to help with everything XML related
public class xmlHelper {
    public static int findXmlResult(Connection db, int instanceId) throws SQLException {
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

    public static int[] getRequestXMLValues(String requestXml) throws Exception {
        var factory = DocumentBuilderFactory.newNSInstance();
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        var document = factory.newDocumentBuilder().parse(new InputSource(new StringReader(requestXml)));
        String value = XPathFactory.newInstance().newXPath().evaluate(  //to be refactored... durch alle Parameter iterieren
                "/*[local-name()='analysis_definition']"
                        + "/*[local-name()='crc_analysis_input_param']"
                        + "/*[local-name()='param' and @column='value']",
                document).strip();
        String secondValue = XPathFactory.newInstance().newXPath().evaluate(
                "/*[local-name()='analysis_definition']"
                        + "/*[local-name()='crc_analysis_input_param']"
                        + "/*[local-name()='param' and @column='secondValue']",
                document).strip();
        if (value.isEmpty()) {
            throw new IllegalArgumentException("Missing analysis parameter value");
        }
        return new int[]{Integer.parseInt(value), Integer.parseInt(secondValue)};
    }

}

