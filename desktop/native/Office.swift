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

    func refreshFile(_ target: [String: Any], retry: Bool = false) throws -> [String: Any] {
        guard let bundle = target["bundleId"] as? String, officeBundles.contains(bundle),
              let path = target["path"] as? String else { try fail("文档刷新参数无效") }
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
        return ["status": "refreshed"]
    }
}
