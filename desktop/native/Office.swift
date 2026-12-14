import AppKit

let officeBundles = ["com.microsoft.Word", "com.microsoft.Excel", "com.microsoft.Powerpoint"]

func officePath(_ raw: String, format: String) throws -> String {
    let path = raw.hasPrefix("/") ? raw : try script("POSIX path of \(quoted(raw))").stringValue ?? ""
    guard path.hasPrefix("/"), URL(fileURLWithPath: path).pathExtension.lowercased() == format,
          FileManager.default.fileExists(atPath: path) else {
        try fail("请先将当前文档保存为 .\(format) 文件，再向 Aside 提问")
    }
    return path
}

extension Assistant {
    func returnFile(_ target: [String: Any]) throws {
        guard let bundle = target["bundleId"] as? String, officeBundles.contains(bundle),
              let raw = target["path"] as? String, let format = target["format"] as? String,
              ["docx", "xlsx", "pptx"].contains(format) else { try fail("原文参数无效") }
        let path = try officePath(raw, format: format)
        let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
        let collection = bundle == "com.microsoft.Word" ? "documents" : bundle == "com.microsoft.Excel" ? "workbooks" : "presentations"
        var location = ""
        let selection = target["selection"] as? [String: Any] ?? [:]
        if bundle == "com.microsoft.Excel", let sheet = selection["sheet"] as? String,
           let ranges = selection["ranges"] as? [String], !ranges.isEmpty {
            location = """
            activate object d
            activate object worksheet \(quoted(sheet)) of d
            select range \(quoted(ranges.joined(separator: ","))) of active sheet
            """
        } else if bundle == "com.microsoft.Word" {
            location = "activate object d"
            if selection["story"] as? String == "main text story",
               let start = selection["start"] as? Int, let end = selection["end"] as? Int, start >= 0, end >= start {
                location += """

                set r to create range d start \(start) end \(end)
                select r
                """
            }
        } else if bundle == "com.microsoft.Powerpoint" {
            location = """
            open POSIX file \(quoted(path))
            if full name of active presentation is not \(quoted(path)) then error "未能激活原文件，请在 Office 中切回原文件"
            """
            if let ids = selection["slideIds"] as? [Int], let id = ids.first {
                location += """

                set slidesForLocation to every slide of d whose slide ID is \(id)
                if (count slidesForLocation) is not 1 then error "原文已打开，原幻灯片已不存在"
                go to slide view of active window number (slide index of item 1 of slidesForLocation)
                """
            }
        } else {
            location = "activate object d"
        }
        _ = try script("""
        tell application id \(quoted(bundle))
            set matches to every \(collection) whose \(identity) is \(quoted(path))
            if (count matches) is 0 then
                open POSIX file \(quoted(path))
                set matches to every \(collection) whose \(identity) is \(quoted(path))
            end if
            if (count matches) is not 1 then error "原文件身份不明确"
            set d to item 1 of matches
            \(location)
            activate
            if \(identity) of \(bundle == "com.microsoft.Word" ? "active document" : bundle == "com.microsoft.Excel" ? "active workbook" : "active presentation") is not \(quoted(path)) then error "未能激活原文件，请在 Office 中切回原文件"
        end tell
        """)
        if let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first { lastExternal = running.processIdentifier }
    }
    func workbookContent(_ path: String) throws -> Data {
        let result = try script("""
        tell application id "com.microsoft.Excel"
            set matches to every workbook whose full name is \(quoted(path))
            if (count matches) is not 1 then error "工作簿已关闭或路径已变化"
            set snapshotRows to {}
            repeat with ws in (get every worksheet of item 1 of matches)
                set end of snapshotRows to {name of ws, get address used range of ws, formula of used range of ws}
            end repeat
            return snapshotRows
        end tell
        """)
        return result.data
    }
    func fileContext(_ target: [String: Any]? = nil, save: Bool = false) throws -> [String: Any]? {
        trackApplication()
        let recent = lastExternal.flatMap { NSRunningApplication(processIdentifier: $0) }
        let bundle = (recent?.bundleIdentifier).flatMap { officeBundles.contains($0) ? $0 : nil }
            ?? target?["bundleId"] as? String
        guard let bundle, officeBundles.contains(bundle) else { return nil }
        guard let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first,
              !running.isTerminated else { try fail("原 Office 应用已关闭，请打开文档后重试") }
        let expected = save ? target?["path"] as? String : nil
        var path = "", format = "", selection: [String: Any] = [:]
        switch bundle {
        case "com.microsoft.Word":
            format = "docx"
            let descriptor = try script("""
            tell application id "com.microsoft.Word"
                if (count documents) is 0 then error "请先打开 Word 文档"
                set d to active document
                set s to selection
                return {posix full name of d, story type of s, (selection start of s) as text, (selection end of s) as text, content of s}
            end tell
            """)
            let data = list(descriptor)
            guard data.count == 5 else { try fail("Word 未返回当前文档和选区") }
            path = try officePath(data[0], format: format)
            // Raw enum codes avoid collisions with AppKit's AppleScript terminology.
            let code = descriptor.atIndex(2)?.enumCodeValue ?? 0
            let stories = ["main text story", "footnotes story", "endnotes story", "comments story", "text frame story",
                           "even pages header story", "primary header story", "even pages footer story", "primary footer story",
                           "first page header story", "first page footer story", "footnote separator story",
                           "footnote continuation separator story", "footnote continuation notice story", "endnote separator story",
                           "endnote continuation separator story", "endnote continuation notice story"]
            let index = Int(code & 0xffff) - 1
            let story = code & 0xffff0000 == 0x02300000 && stories.indices.contains(index) ? stories[index] : "story \(code)"
            selection = ["kind": "word", "label": "Word · \(story) · \(data[2])–\(data[3])",
                         "story": story, "start": Int(data[2]) ?? 0, "end": Int(data[3]) ?? 0,
                         "text": data[2] == data[3] ? "" : data[4]]
        case "com.microsoft.Excel":
            format = "xlsx"
            let data = try script("""
            tell application id "com.microsoft.Excel"
                if (count workbooks) is 0 then error "请先打开 Excel 工作簿"
                set b to active workbook
                set ws to active sheet
                set addresses to {}
                repeat with a in (get areas of selection)
                    set end of addresses to get address (contents of a)
                end repeat
                return {full name of b, name of ws, addresses, get address used range of ws}
            end tell
            """)
            guard data.numberOfItems == 4, let addresses = data.atIndex(3) else { try fail("Excel 未返回当前工作簿和选区") }
            path = try officePath(data.atIndex(1)?.stringValue ?? "", format: format)
            let sheet = data.atIndex(2)?.stringValue ?? "", ranges = list(addresses)
            guard !ranges.isEmpty else { try fail("Excel 没有可读取的单元格选区，请结束单元格编辑后重试") }
            selection = ["kind": "excel", "label": "\(sheet)!\(ranges.joined(separator: ", "))",
                         "sheet": sheet, "ranges": ranges, "usedRange": data.atIndex(4)?.stringValue ?? ""]
        default:
            format = "pptx"
            let data = try script("""
            tell application id "com.microsoft.Powerpoint"
                if (count presentations) is 0 then error "请先打开 PowerPoint 文档"
                set s to selection of active window
                set selectionKind to (selection type of s) as text
                set ids to {}
                try
                    repeat with sl in (get every slide of slide range of s)
                        set end of ids to (slide ID of sl) as text
                    end repeat
                end try
                if (count ids) is 0 then
                    try
                        set ids to {(slide ID of slide of view of active window) as text}
                    end try
                end if
                set names to {}
                try
                    repeat with sh in (get every shape of shape range of s)
                        set end of names to name of sh
                    end repeat
                end try
                set selectedText to ""
                set textOffset to ""
                set textLength to ""
                try
                    set r to text range of s
                    set selectedText to content of r
                    set textOffset to (offset of r) as text
                    set textLength to (text length of r) as text
                end try
                return {full name of active presentation, selectionKind, ids, names, selectedText, textOffset, textLength}
            end tell
            """)
            guard data.numberOfItems == 7 else { try fail("PPT 未返回当前文档和选区") }
            path = try officePath(data.atIndex(1)?.stringValue ?? "", format: format)
            let ids = data.atIndex(3).map { list($0).compactMap(Int.init) } ?? []
            let names = data.atIndex(4).map(list) ?? []
            selection = ["kind": "powerpoint", "label": "PPT · \(ids.map(String.init).joined(separator: ", ")) · \(names.joined(separator: ", "))",
                         "type": data.atIndex(2)?.stringValue ?? "", "slideIds": ids, "shapeNames": names,
                         "text": data.atIndex(5)?.stringValue ?? ""]
            if let offset = Int(data.atIndex(6)?.stringValue ?? "") { selection["offset"] = offset }
            if let length = Int(data.atIndex(7)?.stringValue ?? "") { selection["length"] = length }
        }
        if save {
            guard expected == path else { try fail("当前文档已切换，本次未发送，请重试") }
            let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
            let collection = bundle == "com.microsoft.Word" ? "documents" : bundle == "com.microsoft.Excel" ? "workbooks" : "presentations"
            // Match the captured path again before saving; a renamed or closed file cannot be substituted.
            _ = try script("""
            tell application id \(quoted(bundle))
                set matches to every \(collection) whose \(identity) is \(quoted(path))
                if (count matches) is not 1 then error "当前文档已关闭或路径已变化"
                set d to item 1 of matches
                save d
                if not (saved of d) then error "Office 未保存当前修改，请先保存后重试"
            end tell
            """)
            if bundle == "com.microsoft.Excel" { workbookSnapshots[path] = try workbookContent(path) }
        }
        return ["path": path, "format": format, "app": running.localizedName ?? bundle, "bundleId": bundle,
                "selection": selection, "capturedAt": Date().timeIntervalSince1970 * 1000]
    }

    func refreshFile(_ target: [String: Any], retry: Bool = false, sync: [String: Any]? = nil) throws -> [String: Any] {
        guard let bundle = target["bundleId"] as? String, officeBundles.contains(bundle),
              let path = target["path"] as? String else { try fail("文档刷新参数无效") }
        if bundle == "com.microsoft.Excel", let sync { return try syncWorkbook(path, sync: sync) }
        let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
        let collection = bundle == "com.microsoft.Word" ? "documents" : bundle == "com.microsoft.Excel" ? "workbooks" : "presentations"
        if !retry, bundle == "com.microsoft.Excel", let previous = workbookSnapshots[path],
           (try? workbookContent(path)) != previous {
            return ["status": "pending", "error": "文件已修改。Excel 中的单元格或公式在执行期间发生了变化，已保留；请先处理这些内容再重新打开文件。"]
        }
        let result = try script("""
        tell application id \(quoted(bundle))
            set matches to every \(collection) whose \(identity) is \(quoted(path))
            if (count matches) is 0 then return "closed"
            if (count matches) is not 1 then error "文档窗口身份不明确"
            set d to item 1 of matches
            if not (saved of d) then return "pending"
            close d saving no
            open POSIX file \(quoted(path))
            return "refreshed"
        end tell
        """).stringValue ?? ""
        if result == "pending" {
            return ["status": "pending", "error": "文件已修改。Office 中有本轮执行期间新增的未保存内容，已保留；请先处理这些内容再重新打开文件，以免覆盖磁盘上的修改。"]
        }
        guard result == "closed" || result == "refreshed" else { try fail("Office 未确认刷新文档") }
        // Restore the Excel location after reopening, without changing any cell.
        if bundle == "com.microsoft.Excel", result == "refreshed",
           let selection = target["selection"] as? [String: Any], let sheet = selection["sheet"] as? String,
           let ranges = selection["ranges"] as? [String], !ranges.isEmpty {
            _ = try? script("""
            tell application id "com.microsoft.Excel"
                activate object worksheet \(quoted(sheet)) of active workbook
                select range \(quoted(ranges.joined(separator: ","))) of active sheet
            end tell
            """)
        }
        workbookSnapshots.removeValue(forKey: path)
        return ["status": "refreshed", "method": result == "closed" ? "closed" : "reopened"]
    }
}

private struct ExcelChange {
    let sheet: String
    let column: String
    let row: Int
    let beforeKind: String
    let afterKind: String
    let before: String
    let after: String
    let expectedBefore: String
    let expected: String
    var address: String { "\(column)\(row)" }
}
private func excelLiteral(_ value: [String: Any], input: Bool = false) throws -> (String, String) {
    guard let kind = value["kind"] as? String else { try fail("单元格类型无效") }
    switch kind {
    case "empty": return (kind, quoted(""))
    case "text", "formula":
        guard let text = value["value"] as? String else { try fail("单元格文字无效") }
        if kind == "formula", !text.hasPrefix("=") { try fail("单元格公式无效") }
        return (kind, quoted(input && kind == "text" ? "'" + text : text))
    case "number":
        guard let number = value["value"] as? NSNumber, number.doubleValue.isFinite,
              CFGetTypeID(number) != CFBooleanGetTypeID() else { try fail("单元格数值无效") }
        return (kind, number.stringValue)
    case "boolean":
        guard let boolean = value["value"] as? NSNumber, CFGetTypeID(boolean) == CFBooleanGetTypeID() else { try fail("单元格布尔值无效") }
        return (kind, boolean.boolValue ? "true" : "false")
    default: try fail("不支持的单元格类型")
    }
}
extension Assistant {
    func syncWorkbook(_ path: String, sync: [String: Any]) throws -> [String: Any] {
        guard let input = sync["changes"] as? [[String: Any]] else { try fail("工作簿同步参数无效") }
        var changes: [ExcelChange] = [], identities = Set<String>()
        for cell in input {
            guard let sheet = cell["sheet"] as? String, let address = cell["address"] as? String,
                  address.range(of: "^[A-Z]{1,3}[1-9][0-9]*$", options: .regularExpression) != nil,
                  let before = cell["before"] as? [String: Any], let after = cell["after"] as? [String: Any],
                  identities.insert(sheet + "\0" + address).inserted else { try fail("工作簿同步单元格无效") }
            let column = String(address.prefix(while: { $0.isLetter }))
            let row = Int(address.dropFirst(column.count)) ?? 0
            let columnIndex = column.utf8.reduce(0) { $0 * 26 + Int($1) - 64 }
            guard row <= 1048576, columnIndex <= 16384 else { try fail("单元格超出 Excel 范围") }
            let old = try excelLiteral(before), new = try excelLiteral(after)
            changes.append(ExcelChange(sheet: sheet, column: column, row: row, beforeKind: old.0, afterKind: new.0,
                                       before: try excelLiteral(before, input: true).1, after: try excelLiteral(after, input: true).1,
                                       expectedBefore: old.1, expected: new.1))
        }
        changes.sort { ($0.sheet, $0.column, $0.row) < ($1.sheet, $1.column, $1.row) }
        // Consecutive cells share one range read/write; no selection or window activation is needed.
        var blocks: [[ExcelChange]] = []
        for change in changes {
            if let last = blocks.last?.last, last.sheet == change.sheet, last.column == change.column,
               last.row + 1 == change.row, last.beforeKind == change.beforeKind, last.afterKind == change.afterKind {
                blocks[blocks.count - 1].append(change)
            } else { blocks.append([change]) }
        }
        let matrix: ([String]) -> String = { "{" + $0.map { "{\($0)}" }.joined(separator: ",") + "}" }
        var prepare = "", writes = "", verify = "", rollback = ""
        for (index, block) in blocks.enumerated() {
            let first = block.first!, last = block.last!, name = first.address == last.address ? first.address : "\(first.address):\(last.address)"
            let ref = "r\(index)"
            // Excel returns a scalar for one cell and a matrix for a multi-cell range.
            let old = block.count == 1 ? first.before : matrix(block.map(\.before))
            let new = block.count == 1 ? first.after : matrix(block.map(\.after))
            let expectedBefore = block.count == 1 ? first.expectedBefore : matrix(block.map(\.expectedBefore))
            let expected = block.count == 1 ? first.expected : matrix(block.map(\.expected))
            let beforeProperty = ["number", "boolean"].contains(first.beforeKind) ? "value2" : "formula"
            let afterProperty = ["number", "boolean"].contains(first.afterKind) ? "value2" : "formula"
            prepare += """
            set \(ref) to range \(quoted(name)) of worksheet \(quoted(first.sheet)) of d
            if (merge cells of \(ref)) or (has array of \(ref)) then return "pending:合并单元格或数组公式需要完整刷新，请重新打开文件。"
            considering case
                if (\(beforeProperty) of \(ref)) is not \(expectedBefore) then return \(quoted("pending:\(first.sheet)!\(name) 在执行期间发生变化，已保留。请处理这些编辑后重新打开文件。"))
            end considering
            if (has formula of \(ref)) is not \(first.beforeKind == "formula" ? "true" : "false") then return "pending:目标单元格公式类型发生变化，已保留。"

            """
            writes += "set written to \(index + 1)\nset \(afterProperty) of \(ref) to \(new)\n"
            verify += """
            considering case
                if (\(afterProperty) of \(ref)) is not \(expected) then error \(quoted("\(first.sheet)!\(name) 同步结果未确认"))
            end considering
            if (has formula of \(ref)) is not \(first.afterKind == "formula" ? "true" : "false") then error "同步后公式类型未确认"

            """
            rollback = """
            if written >= \(index + 1) then
                try
                    set \(beforeProperty) of \(ref) to \(old)
                on error
                    set rollbackFailed to true
                end try
            end if

            """ + rollback
        }
        let result = try script("""
        tell application id "com.microsoft.Excel"
            set matches to every workbook whose full name is \(quoted(path))
            if (count matches) is 0 then return "closed"
            if (count matches) is not 1 then error "工作簿窗口身份不明确"
            set d to item 1 of matches
            \(prepare)
            set updating to screen updating
            set written to 0
            try
                set screen updating to false
                \(writes)
                \(verify)
                save d
                if not (saved of d) then error "Excel 未保存同步结果"
            on error errorText number errorCode
                set rollbackFailed to false
                \(rollback)
                set screen updating to updating
                if rollbackFailed then return "pending:同步失败，部分窗口内容未能恢复；磁盘中的修改已保留，请检查原应用后重新打开文件。" & errorText
                return "pending:同步失败，窗口内容已恢复，磁盘中的修改已保留。请检查原应用后重新打开文件。" & errorText
            end try
            set screen updating to updating
            return "refreshed"
        end tell
        """, timeout: 60).stringValue ?? ""
        if result.hasPrefix("pending:") { return ["status": "pending", "error": String(result.dropFirst(8))] }
        guard result == "refreshed" || result == "closed" else { try fail("Excel 未确认同步结果") }
        workbookSnapshots.removeValue(forKey: path)
        return ["status": "refreshed", "method": result == "closed" ? "closed" : "inPlace"]
    }
}
