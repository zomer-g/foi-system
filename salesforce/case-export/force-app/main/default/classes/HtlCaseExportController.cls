/**
 * Backs the Case export actions: the print page HtlCaseExportPrint (browser "Save as PDF",
 * which lays out Hebrew RTL correctly, unlike the server PDF engine) and the Markdown export
 * (LWC quick actions htlExportPdfAction / htlExportMdAction).
 */
public with sharing class HtlCaseExportController {

    public HtlCaseExportService.Header header { get; private set; }
    public List<HtlCaseExportService.Msg> messages { get; private set; }
    public String error { get; private set; }

    // Visualforce: /apex/HtlCaseExportPrint?id=<Case Id>
    public HtlCaseExportController() {
        try {
            Id caseId = Id.valueOf(ApexPages.currentPage().getParameters().get('id'));
            HtlCaseExportService.Bundle ex = HtlCaseExportService.build(caseId);
            header = ex.header;
            messages = ex.messages;
        } catch (Exception e) {
            error = 'לא ניתן להפיק את התיעוד: ' + e.getMessage();
            messages = new List<HtlCaseExportService.Msg>();
        }
    }

    public class Info {
        @AuraEnabled public Id rootId;
        @AuraEnabled public String caseNumber;
        @AuraEnabled public String subject;
        @AuraEnabled public Boolean isChild;
        @AuraEnabled public Integer childCount;
        @AuraEnabled public Integer messageCount;
    }

    @AuraEnabled
    public static Info getInfo(Id caseId) {
        try {
            Info i = new Info();
            i.rootId = HtlCaseExportService.resolveRoot(caseId);
            i.isChild = i.rootId != caseId;
            Case root = [SELECT CaseNumber, Subject FROM Case WHERE Id = :i.rootId];
            i.caseNumber = root.CaseNumber;
            i.subject = root.Subject;
            i.childCount = [SELECT COUNT() FROM Case WHERE ParentId = :i.rootId];
            i.messageCount = [SELECT COUNT() FROM EmailMessage WHERE ParentId = :i.rootId OR Parent.ParentId = :i.rootId];
            return i;
        } catch (Exception e) {
            throw auraError(e);
        }
    }

    @AuraEnabled
    public static Map<String, String> getMarkdown(Id caseId) {
        try {
            HtlCaseExportService.Bundle ex = HtlCaseExportService.build(caseId);
            return new Map<String, String>{
                'fileName' => HtlCaseExportService.fileName(ex.header, 'md'),
                'content' => HtlCaseExportService.toMarkdown(ex)
            };
        } catch (Exception e) {
            throw auraError(e);
        }
    }

    /** Saves the Markdown as a File on the request Case; returns the ContentDocumentId. */
    @AuraEnabled
    public static Id saveMarkdown(Id caseId) {
        try {
            HtlCaseExportService.Bundle ex = HtlCaseExportService.build(caseId);
            String fileName = HtlCaseExportService.fileName(ex.header, 'md');
            Id rootId = ex.header.caseId;
            ContentVersion cv = new ContentVersion(
                Title = fileName.removeEnd('.md'),
                PathOnClient = fileName,
                VersionData = Blob.valueOf(HtlCaseExportService.toMarkdown(ex)),
                FirstPublishLocationId = rootId
            );
            ex = null;
            insert cv;
            return [SELECT ContentDocumentId FROM ContentVersion WHERE Id = :cv.Id].ContentDocumentId;
        } catch (Exception e) {
            throw auraError(e);
        }
    }

    static AuraHandledException auraError(Exception e) {
        AuraHandledException a = new AuraHandledException(e.getMessage());
        a.setMessage(e.getMessage());
        return a;
    }
}
