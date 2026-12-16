import Foundation
import CoreBluetooth

/// The real Bluetooth side of `HueparBLEProvider`. It creates the `CBCentralManager` only when the
/// user first presses Connect, so the system's Bluetooth permission prompt never appears at launch.
/// All callbacks arrive on the main queue.
nonisolated final class CoreBluetoothHueparTransport: NSObject, HueparTransport, CBCentralManagerDelegate, CBPeripheralDelegate {
    var onState: ((HueparTransportState) -> Void)?
    var onFound: ((HueparPeripheral) -> Void)?
    var onLink: ((Bool) -> Void)?
    var onFailure: ((String) -> Void)?
    var onBytes: (([UInt8]) -> Void)?

    private var central: CBCentralManager?
    private var found: [String: CBPeripheral] = [:]
    private var active: CBPeripheral?
    private var commandCharacteristic: CBCharacteristic?
    private var wantsScan = false
    private var announcedLink = false

    private let service = CBUUID(string: HueparProtocol.serviceUUID)
    private let commandUUID = CBUUID(string: HueparProtocol.commandUUID)
    private let dataUUID = CBUUID(string: HueparProtocol.dataUUID)
    private let statusUUID = CBUUID(string: HueparProtocol.statusUUID)

    private func manager() -> CBCentralManager {
        if let central { return central }
        let m = CBCentralManager(delegate: self, queue: .main)
        central = m
        return m
    }

    // MARK: HueparTransport

    func startScan() {
        wantsScan = true
        let m = manager()
        if m.state == .poweredOn { beginScan(m) }
    }

    func stopScan() {
        wantsScan = false
        central?.stopScan()
    }

    func connect(_ id: String) {
        guard let m = central, let p = found[id] else { onFailure?("That meter is no longer in range. Scan again."); return }
        m.stopScan()
        active = p; announcedLink = false; commandCharacteristic = nil
        p.delegate = self
        m.connect(p)
    }

    func disconnect() {
        wantsScan = false
        central?.stopScan()
        if let p = active { central?.cancelPeripheralConnection(p) }
        active = nil; commandCharacteristic = nil; announcedLink = false
    }

    func write(_ bytes: [UInt8]) {
        guard let p = active, let c = commandCharacteristic else { return }
        p.writeValue(Data(bytes), for: c, type: .withoutResponse)
    }

    private func beginScan(_ m: CBCentralManager) {
        // The meter does not advertise its service, so scan widely and filter by name.
        m.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
    }

    // MARK: CBCentralManagerDelegate

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            onState?(.ready)
            if wantsScan { beginScan(central) }
        case .poweredOff: onState?(.off)
        case .unauthorized: onState?(.unauthorized)
        case .unsupported: onState?(.unsupported)
        default: break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? peripheral.name ?? ""
        guard name.hasPrefix(HueparProtocol.namePrefix) else { return }
        let id = peripheral.identifier.uuidString
        found[id] = peripheral
        onFound?(HueparPeripheral(id: id, name: name))
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices([service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        onFailure?("Could not connect to the meter. Make sure it is on and no other app is connected to it.")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard peripheral === active else { return }
        commandCharacteristic = nil; announcedLink = false
        onLink?(false)
    }

    // MARK: CBPeripheralDelegate

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard let s = peripheral.services?.first(where: { $0.uuid == service }) else {
            onFailure?("This device is not a supported Huepar meter (its Bluetooth service was not found).")
            return
        }
        peripheral.discoverCharacteristics([commandUUID, dataUUID, statusUUID], for: s)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for c in service.characteristics ?? [] {
            if c.uuid == commandUUID { commandCharacteristic = c }
            if c.uuid == dataUUID || c.uuid == statusUUID { peripheral.setNotifyValue(true, for: c) }
        }
        if commandCharacteristic == nil { onFailure?("The meter's command channel was not found.") }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard characteristic.uuid == dataUUID, characteristic.isNotifying, !announcedLink, commandCharacteristic != nil else { return }
        announcedLink = true
        onLink?(true)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let value = characteristic.value else { return }
        onBytes?(Array(value))
    }
}
