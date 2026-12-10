#!/bin/bash
# External evidence recorder for mobile#62, 60740c515a595c97ae2bfd62c91770a4088a005b.
# In scratch: bash make-vo.sh; EXACT_SIM=<UDID> ./SeedVO/run.sh
# Default: parent already opened the pinned document at maximum content size.
set -euo pipefail
mkdir SeedVO # refuse to overwrite any existing harness
cd SeedVO
mkdir -p Recorder.xcodeproj/xcshareddata/xcschemes
cat > Host.swift <<'SWIFT'
import UIKit
@main final class Host: UIResponder, UIApplicationDelegate { var window: UIWindow? }
SWIFT
cat > Recorder.swift <<'SWIFT'
import Foundation
import XCTest
import XCUIAutomation

final class Recorder: XCTestCase {
    func emit(_ row: [String: Any]) throws {
        let json = try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
        print("SEED_VO " + String(decoding: json, as: UTF8.self))
    }
    @MainActor func testWalk() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let seed = XCUIApplication(bundleIdentifier: "media.hyper.seed")
        let vo = XCUIDevice.shared.voiceOverService
        let enabled = vo.isEnabled
        defer { if !enabled && vo.isEnabled { do { try vo.disable() } catch { XCTFail("Restore VoiceOver: \(error)") } } }
        seed.activate()
        XCTAssertTrue(seed.wait(for: .runningForeground, timeout: 15))
        // Explicit opt-in only. Never pass launch arguments or relaunch Seed.
        if let url = env["EXACT_LAUNCH_URL"], !url.isEmpty {
            let inputs = seed.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@", [XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.searchField.rawValue]))
            let open = seed.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Open site")).firstMatch
            if open.exists && open.isHittable { open.tap() }
            let named = inputs.matching(NSPredicate(format: "label CONTAINS[c] 'site' OR placeholderValue CONTAINS[c] 'site' OR placeholderValue CONTAINS[c] 'URL' OR label CONTAINS[c] 'address'")).firstMatch
            let field = named.exists ? named : inputs.firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 8), "Open site field unavailable")
            XCTAssertTrue(named.exists || inputs.count == 1, "Ambiguous input")
            field.tap()
            if let value = field.value as? String, !value.isEmpty, value != field.placeholderValue {
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count))
            }
            field.typeText(url + "\n")
            Thread.sleep(forTimeInterval: 2)
        }
        if !enabled { try vo.enable() }
        var history = [String]()
        let cap = min(1200, max(1, Int(env["EXACT_STEPS"] ?? "") ?? 320))
        try emit(["event":"start", "mode":env["EXACT_LAUNCH_URL", default: ""].isEmpty ? "activate" : "field", "cap":cap])
        var silent = 0
        for i in 0..<cap {
            let op = i == 0 ? "currentSpeech" : "moveForward"
            do {
                let speech = try (i == 0 ? vo.currentSpeech() : vo.moveForward()).utterance
                try emit(["event":"speech", "step":i, "op":op, "utterance":speech])
                history.append(speech)
                silent = 0
                // Three identical adjacent phrases alone are weak evidence. Require
                // six for a stuck focus, or three full repeats of a multi-item cycle.
                for p in 1...max(1, history.count / 3) {
                    let copies = p == 1 ? 6 : 3
                    if history.count < p * copies { continue }
                    let tail = Array(history.suffix(p * copies))
                    if (p..<tail.count).allSatisfy({ tail[$0] == tail[$0-p] }) {
                        try emit(["event":"stop", "reason":"repeatedSpeechCycle", "step":i, "period":p]); return
                    }
                }
            } catch {
                let e = error as NSError
                try emit(["event":"error", "step":i, "op":op, "domain":e.domain, "code":e.code, "message":e.localizedDescription])
                guard e.domain == XCUIVoiceOverService.Error.errorDomain && e.code == XCUIVoiceOverService.Error.Code.noSpeech.rawValue else { throw error }
                silent += 1
                if silent >= 3 {
                    try emit(["event":"stop", "reason":"repeatedNoSpeech", "step":i]); XCTAssertFalse(history.isEmpty, "No VoiceOver transcript"); return
                }
                Thread.sleep(forTimeInterval: 0.35)
            }
        }
        try emit(["event":"stop", "reason":"stepCap", "steps":cap]); XCTFail("Traversal truncated at step cap")
    }
}
SWIFT
python3 - <<'PY'
import hashlib, plistlib
from pathlib import Path
from xml.etree.ElementTree import Element, SubElement as E, ElementTree
project=Path('Recorder.xcodeproj'); objects={}
def uid(s):return hashlib.sha1(s.encode()).hexdigest()[:24].upper()
def add(key,isa,**kw):
    k=uid(key); assert k not in objects;objects[k]=dict(isa=isa,**kw);return k
def configs(name, **settings):
    cfg=add(name+' debug','XCBuildConfiguration',name='Debug',buildSettings=settings)
    return add(name+' configs','XCConfigurationList',buildConfigurations=[cfg],defaultConfigurationIsVisible='0',defaultConfigurationName='Debug')
sources=[];products=[];targets=[]
for name,test in [('Host',False),('Recorder',True)]:
    suffix='xctest' if test else 'app'; file=name+'.'+suffix
    src=add(name+' source','PBXFileReference',path=name+'.swift',sourceTree='<group>',lastKnownFileType='sourcecode.swift');sources.append(src)
    prod=add(name+' product','PBXFileReference',path=file,sourceTree='BUILT_PRODUCTS_DIR',explicitFileType='wrapper.cfbundle' if test else 'wrapper.application',includeInIndex='0');products.append(prod)
    phase=add(name+' sources','PBXSourcesBuildPhase',files=[add(name+' build','PBXBuildFile',fileRef=src)],buildActionMask='2147483647',runOnlyForDeploymentPostprocessing='0')
    extra={'TEST_TARGET_NAME':'Host'} if test else {'INFOPLIST_KEY_UILaunchScreen_Generation':'YES'}
    deps=[]
    if test:
        proxy=add('proxy','PBXContainerItemProxy',containerPortal=uid('project'),proxyType='1',remoteGlobalIDString=uid('Host'),remoteInfo='Host');deps=[add('dependency','PBXTargetDependency',target=uid('Host'),targetProxy=proxy)]
    targets.append(add(name,'PBXNativeTarget',name=name,productName=name,productReference=prod,productType='com.apple.product-type.'+('bundle.ui-testing' if test else 'application'),buildRules=[],dependencies=deps,buildPhases=[phase],buildConfigurationList=configs(name,PRODUCT_BUNDLE_IDENTIFIER='org.externalqa.seedvo.'+name.lower(),PRODUCT_NAME='$(TARGET_NAME)',GENERATE_INFOPLIST_FILE='YES',CURRENT_PROJECT_VERSION='1',MARKETING_VERSION='1.0',**extra)))
pgroup=add('products','PBXGroup',name='Products',sourceTree='<group>',children=products)
group=add('root','PBXGroup',sourceTree='<group>',children=sources+[pgroup]);proj=add('project','PBXProject',attributes={'TargetAttributes':{uid('Recorder'):{'TestTargetID':uid('Host')}}},buildConfigurationList=configs('project',SDKROOT='iphonesimulator',SUPPORTED_PLATFORMS='iphonesimulator',IPHONEOS_DEPLOYMENT_TARGET='27.0',SWIFT_VERSION='5.0',TARGETED_DEVICE_FAMILY='1,2',CLANG_ENABLE_MODULES='YES'),compatibilityVersion='Xcode 14.0',developmentRegion='en',knownRegions=['en','Base'],mainGroup=group,productRefGroup=pgroup,projectDirPath='',projectRoot='',targets=targets)
(project/'project.pbxproj').write_bytes(plistlib.dumps(dict(archiveVersion='1',classes={},objectVersion='56',objects=objects,rootObject=proj)))
s=Element('Scheme',LastUpgradeVersion='2700',version='1.7'); entries=E(E(s,'BuildAction',parallelizeBuildables='NO',buildImplicitDependencies='YES'),'BuildActionEntries')
def ref(node,n):E(node,'BuildableReference',BuildableIdentifier='primary',BlueprintIdentifier=uid(n),BlueprintName=n,BuildableName=n+('.app' if n=='Host' else '.xctest'),ReferencedContainer='container:Recorder.xcodeproj')
for n in ['Host','Recorder']:ref(E(entries,'BuildActionEntry',buildForTesting='YES',buildForRunning='NO',buildForProfiling='NO',buildForArchiving='NO',buildForAnalyzing='NO'),n)
t=E(s,'TestAction',buildConfiguration='Debug',selectedDebuggerIdentifier='Xcode.DebuggerFoundation.Debugger.LLDB',selectedLauncherIdentifier='Xcode.DebuggerFoundation.Launcher.LLDB',shouldUseLaunchSchemeArgsEnv='NO');ref(E(E(t,'Testables'),'TestableReference',skipped='NO',parallelizable='NO'),'Recorder');ElementTree(s).write(project/'xcshareddata/xcschemes/Recorder.xcscheme',encoding='utf-8',xml_declaration=True)
PY
cat > run.sh <<'RUN'
#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
: "${EXACT_SIM:?Supply the prepared iOS 27 Simulator UDID or platform=iOS Simulator,id=...}"
case "$EXACT_SIM" in platform=iOS\ Simulator,*) dest=$EXACT_SIM;; *=*) echo 'Expected iOS Simulator destination' >&2; exit 2;; *) dest="platform=iOS Simulator,id=$EXACT_SIM";; esac
pinned='http://localhost:4790/hm/z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53/rich-reading?v=bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
# EXACT_OPEN_SITE=1 selects the embedded pinned URL. An explicit URL is also accepted.
export TEST_RUNNER_EXACT_LAUNCH_URL="${EXACT_LAUNCH_URL:-}"
if [[ ${EXACT_OPEN_SITE:-0} == 1 ]]; then export TEST_RUNNER_EXACT_LAUNCH_URL="${EXACT_LAUNCH_URL:-$pinned}"; fi
export TEST_RUNNER_EXACT_STEPS="${EXACT_STEPS:-320}"
out=$(mktemp -d "$PWD/run.XXXXXX")
echo "Evidence: $out"
xcodebuild test -project Recorder.xcodeproj -scheme Recorder -configuration Debug -destination "$dest" -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1 -derivedDataPath "$PWD/DerivedData" -resultBundlePath "$out/Recorder.xcresult" 2>&1 | tee "$out/xcodebuild.log"
RUN
chmod +x run.sh
printf '%s\n' 'Created SeedVO. Use EXACT_SIM=<prepared UDID> ./SeedVO/run.sh from the scratch directory.'
