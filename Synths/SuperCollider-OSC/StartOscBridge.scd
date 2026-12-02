// Both patches load this file from the same directory in the repository.
(
var root = thisProcess.nowExecutingPath.dirname.dirname.dirname;
var platform = "uname -s".unixCmdGetStdOut.stripWhiteSpace.toLower;
var arch = "uname -m".unixCmdGetStdOut.stripWhiteSpace;
var bin, logPath;
if (arch == "x86_64") { arch = "x64" };
if (arch == "aarch64") { arch = "arm64" };
bin = root +/+ ("osc-bridge/dist/osc-bridge-" ++ platform ++ "-" ++ arch);
~bridge_pid = nil;
if ("lsof -nP -iTCP:8090 -sTCP:LISTEN -t 2>/dev/null".unixCmdGetStdOut.stripWhiteSpace.size > 0) {
    "Port 8090 already has a listener. For a running Hexatone bridge, use the pairing token from its startup output.".postln;
} {
    if (File.exists(bin)) {
        logPath = "mktemp /tmp/hexatone-osc-bridge.XXXXXXXX".unixCmdGetStdOut.stripWhiteSpace;
        if (logPath.size > 0) {
            ~bridge_pid = ("sh -c " ++ ("cd " ++ root.shellQuote ++ " && exec " ++ bin.shellQuote ++ " > " ++ logPath.shellQuote ++ " 2>&1 & echo $!").shellQuote).unixCmdGetStdOut.stripWhiteSpace.asInteger;
            ("OSC bridge launch requested. Pairing token or startup error in " ++ logPath).postln;
        } {
            "Could not create the bridge log. Start the bridge with yarn osc-bridge.".warn;
        };
    } {
        ("Missing OSC bridge: " ++ bin ++ ". Run yarn build-bridge or start yarn osc-bridge.").warn;
    };
};
"Hexatone: select Local via OSC Bridge, set wss://127.0.0.1:8090 and enter the current bridge pairing token.".postln;
)
