i2b2.ExamplePlugin = {};
// ---------------------------------------------------------------------------------------
i2b2.ExamplePlugin.prsDropped = function(sdxData) {
    console.dir("example plugin received patient drop " + JSON.stringify(sdxData));
    let mainDiv = document.getElementsByClassName("psmaindiv-content")[0];
    mainDiv.innerHTML= JSON.stringify(sdxData);
};
// ---------------------------------------------------------------------------------------
i2b2.ExamplePlugin.itemDropped = function(sdxData) {
    console.dir("example plugin received item drop " + JSON.stringify(sdxData));
    let mainDiv = document.getElementsByClassName("maindiv-content")[0];
    mainDiv.innerHTML= JSON.stringify(sdxData);
};
// ---------------------------------------------------------------------------------------
window.addEventListener("I2B2_SDX_READY", (event) => {
    i2b2.sdx.AttachType("ExamplePlugin-psmaindiv", "PRS");

    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "CONCPT");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "PRS");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "ENS");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "PRC");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "QDEF");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "QGDEF");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "QI");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "QM");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "WRK");
    i2b2.sdx.AttachType("ExamplePlugin-maindiv", "XML");

    // drop event handlers used by this plugin
    i2b2.sdx.setHandlerCustom("ExamplePlugin-psmaindiv", "PRS", "DropHandler", i2b2.ExamplePlugin.prsDropped);

    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "CONCPT", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "PRS", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "ENS", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "PRC", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "QDEF", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "QGDEF", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "Qi", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "QM", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "WRK", "DropHandler", i2b2.ExamplePlugin.itemDropped);
    i2b2.sdx.setHandlerCustom("ExamplePlugin-maindiv", "XML", "DropHandler", i2b2.ExamplePlugin.itemDropped);
});

/* // ---------------------------------------------------------------------------------------
function saveState() {
    i2b2.model.stateString = document.getElementById("stateString").value;
    i2b2.state.save();
}
// ---------------------------------------------------------------------------------------
function sendInitMsg() {
    console.log("sending Init message...");
    window.parent.postMessage({"msgType":"INIT"}, "/");
}
// ---------------------------------------------------------------------------------------
function sendTestMsg() {
    console.log("sending test message...");
    let ajaxData = {
        ont_synonym_records: "N",
        ont_hidden_records: "N"
    };
    i2b2.ajax.ONT.GetCategories(ajaxData).then((data)=> {
        console.log("Got response base from ONT.GetCategories()");
        console.log(data);
    })
}
// ---------------------------------------------------------------------------------------
function testAuthTunnelVar() {
    i2b2.authorizedTunnel.variable["i2b2.PM.model.isAdmin"].then((isReallyAnAdmin) => {
        if (isReallyAnAdmin) {
            alert("You ARE logged in as an Administrator");
        } else {
            alert("You are NOT logged in as an Administrator");
        }
    });
}
// ---------------------------------------------------------------------------------------
function testAuthTunnelFunc() {
    i2b2.authorizedTunnel.function["i2b2.h.getDomain"]().then((domain) => {
        alert("The i2b2 domain is: "+domain);
    });
} */

function startPythonAnalisys() {
        let analysisDefinition =
        '<analysis_definition>' +
        '<analysis_plugin_name>PYTHON_DOUBLE</analysis_plugin_name>' +
        '<version>1.0</version>' +
        '<crc_analysis_input_param>' +
        '<param column="value" type="int">21</param>' +
        '</crc_analysis_input_param>' +
        '<crc_analysis_result_list>' +
        '<result_output name="XML" full_name="XML" priority_index="1"/>' +
        '</crc_analysis_result_list>' +
        '</analysis_definition>';

    i2b2.ajax.CRC.runTestAnalysis({     //this starts the analyis script with the arguments from above. As this writes the result into the DB we have to get the result XML down below
        analysis_definition: analysisDefinition
    }).then(async function(response) {
        await i2b2.ajax.CRC.getQueryResultInstanceList_fromQueryResultInstanceId({  //after successfully executuung the analysis script we can now get our result XML we therefore have to pass the queryResult Instance ID .... currently it is just mocked but we can get the ID from the response before
        qr_key_value: "12"
        }).then(function(resultInstanceList) {
            console.log("PYTHON_DOUBLE result instance list:", resultInstanceList);
        }).catch(function(error) {
            console.error("PYTHON_DOUBLE failed to get result instance list:", error);
        });
    }).catch(function(error) {
        console.error("PYTHON_DOUBLE failed:", error);
    });
}

function startJavaAnalisys() {
    const statusElement = ensureJavaAnalysisStatusElement();
    setJavaAnalysisStatus(statusElement, "JAVA_TEST wird gestartet...");

    let analysisDefinition =
        '<analysis_definition>' +
        '<analysis_plugin_name>JAVA_TEST</analysis_plugin_name>' +
        '<version>1.0</version>' +
        '<crc_analysis_input_param>' +
        '<param column="value" type="int">21</param>' +
        '</crc_analysis_input_param>' +
        '<crc_analysis_result_list>' +
        '<result_output name="XML" full_name="XML" priority_index="1"/>' +
        '</crc_analysis_result_list>' +
        '</analysis_definition>';

    i2b2.ajax.CRC.runTestAnalysis({
        analysis_definition: analysisDefinition
    }).then(async function(response) {
        const run = parseJavaXml(response, "Startantwort");
        const result = run.getElementsByTagNameNS("*", "query_result_instance")[0];
        const resultId = result && getJavaXmlText(result, "result_instance_id");
        const queryInstanceId = result && getJavaXmlText(result, "query_instance_id");
        if (!resultId || !queryInstanceId) {
            throw new Error("JAVA_TEST response is missing its query or result instance ID");
        }

        showJavaAnalysisStatus(result, statusElement);
        await pollJavaAnalysis(queryInstanceId, resultId, statusElement);

        const resultResponse = await i2b2.ajax.CRC.getQueryResultInstanceList_fromQueryResultInstanceId({
            qr_key_value: resultId
        });
        const resultXml = parseJavaXml(resultResponse, "Ergebnis");
        const xmlValue = getJavaXmlText(resultXml, "xml_value");
        const resultDocument = parseJavaXml(xmlValue, "Analyseergebnis");
        const value = resultDocument.querySelector('data[column="doubled_value"]');
        if (!value) {
            throw new Error("Missing doubled_value for JAVA_TEST result " + resultId);
        }

        setJavaAnalysisStatus(statusElement, "JAVA_TEST abgeschlossen: " + value.textContent);
        console.log("JAVA_TEST doubled_value:", value.textContent);
    }).catch(function(error) {
        setJavaAnalysisStatus(statusElement, "JAVA_TEST fehlgeschlagen: " + error.message);
        console.error("JAVA_TEST failed:", error);
    });
}

function parseJavaXml(xmlString, description) {
    const xml = new DOMParser().parseFromString(xmlString, "text/xml");
    if (xml.querySelector("parsererror")) {
        throw new Error("Could not parse JAVA_TEST " + description + " XML");
    }
    return xml;
}

function getJavaXmlText(parent, localName) {
    const element = parent.getElementsByTagNameNS("*", localName)[0];
    return element ? element.textContent.trim() : "";
}

function setJavaAnalysisStatus(statusElement, text) {
    if (statusElement) {
        statusElement.textContent = text;
    }
}

function ensureJavaAnalysisStatusElement() {
    let statusElement = document.getElementById("javaAnalysisStatus");
    if (statusElement) {
        return statusElement;
    }

    statusElement = document.createElement("p");
    statusElement.id = "javaAnalysisStatus";
    statusElement.setAttribute("aria-live", "polite");
    const startButton = document.querySelector('button[onclick="startJavaAnalisys()"]');
    if (startButton) {
        startButton.insertAdjacentElement("afterend", statusElement);
    } else {
        document.body.appendChild(statusElement);
    }
    return statusElement;
}

function showJavaAnalysisStatus(result, statusElement) {
    const statusType = result.getElementsByTagNameNS("*", "query_status_type")[0];
    const status = statusType ? getJavaXmlText(statusType, "name") : "";
    const message = getJavaXmlText(result, "message");
    const progress = message ? JSON.parse(message) : {};

    const progressDetails = [];
    if (progress.percent !== undefined) {
        progressDetails.push(progress.percent + "%");
    }
    if (progress.current) {
        progressDetails.push(progress.current);
    }
    const progressText = progressDetails.length
        ? " (" + progressDetails.join(" - ") + ")"
        : "";
    setJavaAnalysisStatus(statusElement,
        "JAVA_TEST: " + (status || "unbekannter Status") + progressText);
    return {status: status, message: message};
}

async function pollJavaAnalysis(queryInstanceId, resultInstanceId, statusElement) {
    const terminalErrors = ["ERROR", "INCOMPLETE", "TIMEOUT"];
    while (true) {
        const response = await i2b2.ajax.CRC.getQueryResultInstanceList_fromQueryInstanceId({
            qi_key_value: queryInstanceId
        });
        const statusXml = parseJavaXml(response, "Status");
        const resultInstances = Array.from(
            statusXml.getElementsByTagNameNS("*", "query_result_instance")
        );
        const result = resultInstances.find(function(instance) {
            return getJavaXmlText(instance, "result_instance_id") === resultInstanceId;
        });
        if (!result) {
            throw new Error("No result returned");
        }

        const state = showJavaAnalysisStatus(result, statusElement);

        if (["COMPLETED", "FINISHED"].includes(state.status)) {
            return;
        }
        if (terminalErrors.includes(state.status)) {
            throw new Error("Analysis ended with status " + state.status
                + (state.message ? ": " + state.message : ""));
        }
        await new Promise(function(resolve) {
            window.setTimeout(resolve, 1000);
        });
    }
}


// ---------------------------------------------------------------------------------------
window.addEventListener("I2B2_READY", ()=> {
    // the i2b2 framework is loaded and ready (including population of i2b2.model namespace)
    if (i2b2.model.stateString === undefined) i2b2.model.stateString = "";
    document.getElementById("stateString").value = i2b2.model.stateString;
});
