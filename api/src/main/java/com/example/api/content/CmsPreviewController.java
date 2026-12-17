package com.example.api.content;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClientException;

import java.io.IOException;

@RestController
@RequestMapping("/content/preview")
public class CmsPreviewController {

    private final CmsPreviewTokenService tokenService;
    private final CmsPreviewContentService contentService;

    public CmsPreviewController(
            CmsPreviewTokenService tokenService,
            CmsPreviewContentService contentService
    ) {
        this.tokenService = tokenService;
        this.contentService = contentService;
    }

    @GetMapping("/session")
    public ResponseEntity<CmsPreviewContentService.PreviewTarget> session(
            @RequestHeader(value = "X-CMS-Preview-Token", required = false) String token
    ) {
        CmsPreviewTokenService.PreviewClaims claims = tokenService.verify(token);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .header("Pragma", "no-cache")
                .body(contentService.load(claims));
    }

    @RequestMapping(path = "/media/{fileId}", method = {RequestMethod.GET, RequestMethod.HEAD})
    public void media(
            @PathVariable String fileId,
            @RequestHeader(value = "X-CMS-Preview-Token", required = false) String token,
            HttpServletRequest request,
            HttpServletResponse response
    ) throws IOException {
        response.setHeader("Cache-Control", "private, no-store, max-age=0");
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
        response.setHeader("Cross-Origin-Resource-Policy", "same-origin");

        CmsPreviewTokenService.PreviewClaims claims = tokenService.verify(token);
        try {
            contentService.streamMedia(claims, fileId, "HEAD".equals(request.getMethod()), (type, size) -> {
                response.setContentType(type.toString());
                response.setContentLengthLong(size);
            }, response.getOutputStream());
        } catch (RestClientException error) {
            if (response.isCommitted()) throw new IOException("Preview image stream failed", error);
            response.resetBuffer();
            response.setHeader("Content-Type", null);
            response.setContentLengthLong(0);
            response.setStatus(HttpServletResponse.SC_BAD_GATEWAY);
        }
    }
}
