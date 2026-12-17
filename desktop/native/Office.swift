import AppKit

let officeBundles = ["com.microsoft.Word", "com.microsoft.Excel", "com.microsoft.Powerpoint"]

func officePath(_ raw: String, format: String) throws -> String {
    let path = raw.hasPrefix("/") ? raw : try script("POSIX path of \(quoted(raw))").stringValue ?? ""
    guard path.hasPrefix("/"), URL(fileURLWithPath: path).pathExtension.lowercased() == format,
          FileManager.default.fileExists(atPath: path) else {
        try fail("请先将当前文档保存为 .\(format) 文件，再向 Aside 提问")
    }
    return URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath().path
}

extension Assistant {
    func officeWindowPath(_ path: String, bundle: String) throws -> String? {
        guard NSRunningApplication.runningApplications(withBundleIdentifier: bundle).contains(where: { !$0.isTerminated }) else { return nil }
        let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
        let collection = bundle == "com.microsoft.Word" ? "documents" : bundle == "com.microsoft.Excel" ? "workbooks" : "presentations"
        let names = list(try script("tell application id \(quoted(bundle)) to get \(identity) of every \(collection)"))
        let canonical = URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath().path
        let matches = names.filter { (try? officePath($0, format: URL(fileURLWithPath: path).pathExtension.lowercased())) == canonical }
        guard matches.count <= 1 else { try fail("文档窗口身份不明确") }
        return matches.first
    }

    func fileContext(_ target: [String: Any]? = nil, save: Bool = false) throws -> [String: Any]? {
        if save, let target {
            guard let bundle = target["bundleId"] as? String, let path = target["path"] as? String,
                  ["com.microsoft.Word", "com.microsoft.Powerpoint"].contains(bundle) else { try fail("文档保存参数无效") }
            guard let live = try officeWindowPath(path, bundle: bundle) else { try fail("本轮文档已关闭或路径已变化，请重新选择") }
            let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
            let collection = bundle == "com.microsoft.Word" ? "documents" : "presentations"
            _ = try script("""
            tell application id \(quoted(bundle))
                set matches to every \(collection) whose \(identity) is \(quoted(live))
                if (count matches) is not 1 then error "文档窗口身份不明确"
                set d to item 1 of matches
                save d
                if not (saved of d) then error "Office 未保存当前修改，请先保存后重试"
            end tell
            """)
            return target
        }
        trackApplication()
        let recent = lastExternal.flatMap { NSRunningApplication(processIdentifier: $0) }
        let bundle = (recent?.bundleIdentifier).flatMap { officeBundles.contains($0) ? $0 : nil }
            ?? target?["bundleId"] as? String
        guard let bundle, officeBundles.contains(bundle) else { return nil }
        guard let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first,
              !running.isTerminated else { try fail("原 Office 应用已关闭，请打开文档后重试") }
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
        return ["path": path, "format": format, "app": running.localizedName ?? bundle, "bundleId": bundle,
                "selection": selection, "capturedAt": Date().timeIntervalSince1970 * 1000]
    }

    func refreshFile(_ target: [String: Any]) throws -> [String: Any] {
        guard let bundle = target["bundleId"] as? String,
              ["com.microsoft.Word", "com.microsoft.Powerpoint"].contains(bundle),
              let path = target["path"] as? String else { try fail("文档刷新参数无效") }
        guard let live = try officeWindowPath(path, bundle: bundle) else { return ["status": "refreshed", "method": "closed"] }
        let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
        let collection = bundle == "com.microsoft.Word" ? "documents" : "presentations"
        let result = try script("""
        tell application id \(quoted(bundle))
            set matches to every \(collection) whose \(identity) is \(quoted(live))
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
            return ["status": "pending", "reason": "conflict", "error": "Office 窗口有未保存内容，已保留；请先处理这些内容再重新打开文件，以免覆盖磁盘上的修改。"]
        }
        guard result == "closed" || result == "refreshed" else { try fail("Office 未确认刷新文档") }
        return ["status": "refreshed", "method": result == "closed" ? "closed" : "reopened"]
    }
}
